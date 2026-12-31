// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestAppleReviewFixturesThroughCommand(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "releaseguard")
	if out, err := exec.Command("go", "build", "-buildvcs=false", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v: %s", err, out)
	}
	b, err := os.ReadFile("../testdata/review-fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var data struct {
		Fixtures []struct {
			Name, Path, Source string
			Hits               int
		}
	}
	if err := json.Unmarshal(b, &data); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range data.Fixtures {
		t.Run(fixture.Name, func(t *testing.T) {
			root := t.TempDir()
			for _, dir := range []string{"desktop/native", "clients/swift"} {
				if err := os.MkdirAll(filepath.Join(root, dir), 0700); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(filepath.Join(root, "desktop/native", fixture.Path), []byte(fixture.Source), 0600); err != nil {
				t.Fatal(err)
			}
			out, err := exec.Command(binary, "--root", root).CombinedOutput()
			if fixture.Hits == 0 {
				if err != nil {
					t.Fatalf("valid source rejected: %v: %s", err, out)
				}
				return
			}
			exit, ok := err.(*exec.ExitError)
			if !ok || exit.ExitCode() != 1 || !strings.Contains(string(out), "desktop/native/"+fixture.Path+":") {
				t.Fatalf("bad source accepted or wrong diagnostic: %v: %s", err, out)
			}
		})
	}
}

func TestAppleBinaryCommandRejectsCompiledName(t *testing.T) {
	guard := filepath.Join(t.TempDir(), "releaseguard")
	if out, err := exec.Command("go", "build", "-buildvcs=false", "-o", guard, ".").CombinedOutput(); err != nil {
		t.Fatalf("guard build: %v: %s", err, out)
	}
	for name, source := range map[string]string{
		"public":            `package main; import "fmt"; func main(){fmt.Print("publicSelector")}`,
		"split-source-name": `package main; import "fmt"; func main(){fmt.Print("_" + "webProcessIdentifier")}`,
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			sourcePath := filepath.Join(dir, "main.go")
			binary := filepath.Join(dir, "release")
			if err := os.WriteFile(sourcePath, []byte(source), 0600); err != nil {
				t.Fatal(err)
			}
			if out, err := exec.Command("go", "build", "-buildvcs=false", "-o", binary, sourcePath).CombinedOutput(); err != nil {
				t.Fatalf("fixture build: %v: %s", err, out)
			}
			out, err := exec.Command(guard, "--binary", binary).CombinedOutput()
			if name == "public" {
				if err != nil {
					t.Fatalf("public binary rejected: %v: %s", err, out)
				}
				return
			}
			exit, ok := err.(*exec.ExitError)
			if !ok || exit.ExitCode() != 1 || !strings.Contains(string(out), "denylisted Apple SPI _webProcessIdentifier") {
				t.Fatalf("denylisted binary accepted: %v: %s", err, out)
			}
		})
	}
}

// Test builds should work even when Git cannot read a linked worktree's status.
// A test that reads VCS metadata must explain why on the build call itself.
func TestGoBuildsSkipVCSStamping(t *testing.T) {
	fset := token.NewFileSet()
	err := filepath.WalkDir("../../..", func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && (entry.Name() == "vendor" || entry.Name() == "testdata") {
			return filepath.SkipDir
		}
		if entry.IsDir() || !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, parser.ParseComments)
		if err != nil {
			return err
		}
		// A trailing comment belongs to the whole statement, which may wrap the
		// command in a call to CombinedOutput.
		reasons := map[int]bool{}
		for _, group := range file.Comments {
			reason, found := strings.CutPrefix(strings.TrimSpace(group.Text()), "Needs VCS stamp:")
			if found && strings.TrimSpace(reason) != "" {
				reasons[fset.Position(group.Pos()).Line] = true
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok || !missingBuildVCSFlag(call) {
				return true
			}
			if reasons[fset.Position(call.End()).Line] {
				return true
			}
			t.Errorf("%s: go build requires -buildvcs=false or a // Needs VCS stamp: <reason> comment", fset.Position(call.Pos()))
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func missingBuildVCSFlag(call *ast.CallExpr) bool {
	command, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || (command.Sel.Name != "Command" && command.Sel.Name != "CommandContext") {
		return false
	}
	args := call.Args
	if command.Sel.Name == "CommandContext" && len(args) > 0 {
		args = args[1:]
	}
	if len(args) < 2 || !stringArgument(args[0], "go") || !stringArgument(args[1], "build") {
		return false
	}
	for _, arg := range args[2:] {
		if stringArgument(arg, "-buildvcs=false") {
			return false
		}
	}
	return true
}

func stringArgument(arg ast.Expr, want string) bool {
	literal, ok := arg.(*ast.BasicLit)
	if !ok || literal.Kind != token.STRING {
		return false
	}
	value, err := strconv.Unquote(literal.Value)
	return err == nil && value == want
}
