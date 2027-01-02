//go:build darwin || linux

package owndevices

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"slices"

	"golang.org/x/sys/unix"
)

var ErrRevision = errors.New("older or conflicting device revision")

// Folder pins a user-selected directory. One writer per alias, serialized
// by the caller. Keep the previous authenticated snapshot outside sync.
type Folder struct {
	dir  *os.File
	aead cipher.AEAD
}

func OpenFolder(path string, key [32]byte) (*Folder, error) {
	aead, err := groupCipher(key)
	if err != nil {
		return nil, err
	}
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	return &Folder{os.NewFile(uintptr(fd), "devices"), aead}, nil
}

func groupCipher(key [32]byte) (cipher.AEAD, error) {
	if key == [32]byte{} {
		return nil, ErrInvalid
	}
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (f *Folder) Close() error {
	f.aead = nil
	return f.dir.Close()
}

func filename(device string) string { return "modelplan-" + device + ".v1" }

// Never enumerate arbitrary directory entries or follow a link. Recheck the
// opened inode and bound the read even if the file grows after stat.
func (f *Folder) read(device string) (Snapshot, error) {
	if !validAlias(device) || f.aead == nil {
		return Snapshot{}, ErrInvalid
	}
	name := filename(device)
	dir := int(f.dir.Fd())
	limit := int64(MaxBytes + f.aead.Overhead())
	var st unix.Stat_t
	if err := unix.Fstatat(dir, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return Snapshot{}, err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG || st.Nlink != 1 || st.Size > limit {
		return Snapshot{}, ErrInvalid
	}
	fd, err := unix.Openat(dir, name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return Snapshot{}, err
	}
	file := os.NewFile(uintptr(fd), name)
	defer file.Close()
	var opened unix.Stat_t
	if unix.Fstat(fd, &opened) != nil || opened.Mode&unix.S_IFMT != unix.S_IFREG || opened.Nlink != 1 || opened.Ino != st.Ino || opened.Dev != st.Dev || opened.Size > limit {
		return Snapshot{}, ErrInvalid
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(data)) > limit {
		return Snapshot{}, ErrInvalid
	}
	plain, err := f.aead.Open(nil, nil, data, []byte(name))
	if err != nil {
		return Snapshot{}, ErrInvalid
	}
	s, err := Decode(plain)
	if err != nil || s.Device != device {
		return Snapshot{}, ErrInvalid
	}
	return s, nil
}

// Publish ignores clock-only changes. The caller owns the monotone revision
// counter. A damaged existing file must be recovered before publishing.
func (f *Folder) Publish(s Snapshot) (bool, error) {
	plain, err := Encode(s)
	if err != nil {
		return false, err
	}
	prev, err := f.read(s.Device)
	if err == nil {
		if slices.Equal(prev.Records, s.Records) {
			return false, nil
		}
		if s.Revision <= prev.Revision {
			return false, ErrRevision
		}
	} else if !errors.Is(err, unix.ENOENT) {
		return false, err
	}
	name := filename(s.Device)
	data := f.aead.Seal(nil, nil, plain, []byte(name))
	dir := int(f.dir.Fd())
	tmp := ".partial-" + rand.Text()
	fd, err := unix.Openat(dir, tmp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return false, err
	}
	file := os.NewFile(uintptr(fd), tmp)
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	if e := file.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = unix.Renameat(dir, tmp, dir, name)
	}
	if err != nil {
		unix.Unlinkat(dir, tmp, 0)
		return false, err
	}
	return true, nil
}

// Refresh retains last known data on a partial download, replay or conflict.
// An error means the returned snapshot is stale or unavailable.
func (f *Folder) Refresh(device string, last Snapshot) (Snapshot, error) {
	if last.Version != 0 && (last.Device != device || last.Validate() != nil) {
		return Snapshot{}, ErrInvalid
	}
	s, err := f.read(device)
	if err != nil {
		return last, err
	}
	if s.Revision < last.Revision || s.Revision == last.Revision && (s.Seen != last.Seen || !slices.Equal(s.Records, last.Records)) {
		return last, ErrRevision
	}
	return s, nil
}
