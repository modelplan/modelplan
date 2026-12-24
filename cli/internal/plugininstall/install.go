// Package plugininstall runs fixed, documented host marketplace commands.
// It does not inspect credentials or edit a host's configuration directly.
package plugininstall

import (
	"context"
	"errors"
	"io"
	"os/exec"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

var ErrTool = errors.New("supported tools are claude-code and codex")

// Result is the producer-owned wire receipt shared with app-server.
type Result = wire.PluginInstallResult

// Environment lets tests use fixture CLIs without installing real plugins.
type Environment struct {
	LookPath func(string) (string, error)
	Run      func(context.Context, string, []string, io.Reader, io.Writer, io.Writer) error
}

func Install(ctx context.Context, tool string, execute bool, stdin io.Reader, stdout, stderr io.Writer, env Environment) (Result, error) {
	r := Result{SchemaVersion: 1, Tool: wire.PluginTool(tool), Status: "instructions"}
	switch tool {
	case "claude-code":
		r.Commands = [][]string{
			{"claude", "plugin", "marketplace", "add", "modelplan/modelplan"},
			{"claude", "plugin", "install", "modelplan@modelplan"},
		}
		r.Docs = "https://github.com/modelplan/modelplan/tree/main/claude-code"
	case "codex":
		r.Commands = [][]string{
			{"codex", "plugin", "marketplace", "add", "modelplan/modelplan", "--sparse", ".agents", "--sparse", "codex"},
			{"codex", "plugin", "add", "modelplan-codex@modelplan"},
		}
		r.Docs = "https://github.com/modelplan/modelplan/tree/main/codex"
	default:
		return r, ErrTool
	}
	if !execute {
		r.Status = "planned"
		return r, nil
	}
	if env.LookPath == nil {
		env.LookPath = exec.LookPath
	}
	path, err := env.LookPath(r.Commands[0][0])
	if err != nil || toolcli.InsideOtherApp(path) {
		// Missing host, or one only inside another app's bundle (never run, owner build-6 #14):
		// print the same commands instead.
		return r, nil
	}
	if env.Run == nil {
		env.Run = func(ctx context.Context, path string, args []string, stdin io.Reader, stdout, stderr io.Writer) error {
			cmd, err := toolcli.Command(toolcli.WithUserAsked(ctx), path, args...) // an explicit install
			if err != nil {
				return err
			}
			cmd.Stdin, cmd.Stdout, cmd.Stderr = stdin, stdout, stderr
			// Inherit the App's supplied environment, including system proxy settings.
			return toolcli.Run(cmd)
		}
	}
	for _, command := range r.Commands {
		if err := env.Run(ctx, path, command[1:], stdin, stdout, stderr); err != nil {
			r.Status = "failed"
			return r, errors.New("host plugin installation failed; the next step was not run")
		}
		r.Completed++
	}
	r.Status = "installed"
	return r, nil
}
