package main

import (
	"fmt"
	"os"
	"path/filepath"
)

var DBPath string
var DataDir string

func InitPaths() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	base := filepath.Dir(exe)
	// go run 时 exe 在临时目录，退回到工作目录
	if filepath.Base(base) == "go-build" {
		if wd, err := os.Getwd(); err == nil {
			base = wd
		}
	}
	DataDir = filepath.Join(base, "data")
	DBPath = filepath.Join(DataDir, "model-test.db")
	if err := os.MkdirAll(DataDir, 0o755); err != nil {
		return err
	}
	return nil
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "fatal:", err)
		os.Exit(1)
	}
}
