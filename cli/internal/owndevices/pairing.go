//go:build darwin || linux

package owndevices

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"slices"

	"golang.org/x/sys/unix"
)

// Device is an in-memory study. All paired computers are equally trusted.
// The shared key authenticates group membership, not individual authors.
// Serialize operations. Never store the invitation or key in the sync folder.
type Device struct {
	folder *Folder
	key    [32]byte
	id     string
	last   map[string]Snapshot
}

func Start(path string) (*Device, error) {
	var key [32]byte
	rand.Read(key[:])
	return start(path, key)
}

func start(path string, key [32]byte) (*Device, error) {
	f, err := OpenFolder(path, key)
	if err != nil {
		return nil, err
	}
	return &Device{folder: f, key: key, id: NewAlias(), last: map[string]Snapshot{}}, nil
}

func (d *Device) Alias() string { return d.id }

// Invitation is a reusable bearer secret for private, direct transfer.
// Confirm the second computer's returned alias with Trust on the first.
func (d *Device) Invitation() string {
	if d.id == "" {
		return ""
	}
	return d.id + "." + base64.RawURLEncoding.EncodeToString(d.key[:])
}

func Join(path, invitation string) (*Device, error) {
	if len(invitation) != 76 || invitation[32] != '.' || !validAlias(invitation[:32]) {
		return nil, ErrInvalid
	}
	b, err := base64.RawURLEncoding.Strict().DecodeString(invitation[33:])
	if err != nil || len(b) != 32 {
		return nil, ErrInvalid
	}
	d, err := start(path, [32]byte(b))
	if err != nil {
		return nil, err
	}
	d.last[invitation[:32]] = Snapshot{}
	return d, nil
}

func (d *Device) Trust(peer string) error {
	if d.id == "" || !validAlias(peer) || peer == d.id {
		return ErrInvalid
	}
	if _, ok := d.last[peer]; !ok {
		n := len(d.last)
		if _, own := d.last[d.id]; own {
			n--
		}
		if n >= 15 {
			return ErrInvalid
		}
		d.last[peer] = Snapshot{}
	}
	return nil
}

func (d *Device) Publish(s Snapshot) (bool, error) {
	if d.id == "" || s.Device != d.id {
		return false, ErrInvalid
	}
	old := d.last[d.id]
	if old.Version != 0 && (s.Revision < old.Revision || s.Revision == old.Revision && !slices.Equal(s.Records, old.Records)) {
		return false, ErrRevision
	}
	wrote, err := d.folder.Publish(s)
	if err == nil && wrote {
		s.Records = slices.Clone(s.Records)
		d.last[d.id] = s
	}
	return wrote, err
}

// Read includes last known values for offline peers. Always display the
// returned stale aliases, even when there was never a usable snapshot.
func (d *Device) Read() (Report, []string, error) {
	if d.id == "" {
		return Report{}, nil, ErrInvalid
	}
	var stale []string
	var all []Snapshot
	for id, prev := range d.last {
		s, err := d.folder.Refresh(id, prev)
		if err != nil {
			stale = append(stale, id)
		}
		if s.Version != 0 {
			d.last[id] = s
			all = append(all, s)
		}
	}
	slices.Sort(stale)
	report, err := Merge(all...)
	return report, stale, err
}

func (d *Device) eraseOwn() error {
	err := unix.Unlinkat(int(d.folder.dir.Fd()), filename(d.id), 0)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	return err
}

// Remove resets the group. Reinvite retained peers privately. Even if
// cleanup fails no new publication will use the removed peer's key.
func (d *Device) Remove(peer string) error {
	if _, ok := d.last[peer]; !ok || peer == d.id {
		return ErrInvalid
	}
	var key [32]byte
	rand.Read(key[:])
	aead, err := groupCipher(key)
	if err != nil {
		return err
	}
	err = d.eraseOwn()
	clear(d.last)
	d.key, d.id, d.folder.aead = key, NewAlias(), aead
	return err
}

// Forget drops local state even on unlink failure. Copies already held by
// other computers and the sync provider cannot be recalled.
func (d *Device) Forget() error {
	if d.id == "" {
		return nil
	}
	err := errors.Join(d.eraseOwn(), d.folder.Close())
	clear(d.last)
	*d = Device{}
	return err
}
