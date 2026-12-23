// SPDX-License-Identifier: MIT
package appserver

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
)

const maxNoticeMarksBytes = 512 << 10

func loadNoticeMarks(path string) (noticeMarks, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return noticeMarks{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxNoticeMarksBytes+1))
	if err != nil {
		return nil, err
	}
	var marks noticeMarks
	if len(data) > maxNoticeMarksBytes || json.Unmarshal(data, &marks) != nil || marks == nil {
		return nil, errors.New("invalid desktop notice marks")
	}
	return marks, nil
}

func saveNoticeMarks(path string, marks noticeMarks) error {
	data, err := json.Marshal(marks)
	if err != nil {
		return err
	}
	if len(data) > maxNoticeMarksBytes {
		return errors.New("desktop notice marks exceed limit")
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".desktop-notices-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
