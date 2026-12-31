# State written by a release

`v0.5.101/` was generated on 2026-12-31 UTC using the published [Linux arm64 archive](https://github.com/modelplan/modelplan/releases/download/v0.5.101/modelplan_linux_arm64.tar.gz) (the generating host is arm64). Its SHA-256 matched `claude-code/cli-pin.json` (`0a062eb9631d0b51187adc5b6e2e6fb8c21fdf38ccdbc0ff7e3a54c42c7f329c`). The offline generator copied the synthetic home's config and cache byte for byte. The tests select this fixture and check its version against the pin.

`v0.5.98/` was generated on 2026-12-27 UTC using the published [Linux amd64 archive](https://github.com/modelplan/modelplan/releases/download/v0.5.98/modelplan_linux_amd64.tar.gz). Its SHA-256 matched `claude-code/cli-pin.json` (`1dd1c3725c95e7f644b45df96bfc82ee89788692326aebef076745ce0f80a60c`). The offline generator copied the synthetic home's config and cache byte for byte.

`v0.5.92/` is the config folder and the store folder that the released `modelplan` v0.5.92 wrote: the published `linux_amd64` archive (SHA-256 `ebfbd72240fbf44b86dc7da6de513e6b5579502ba66bb26cc7ddd040e907c4ea`, as pinned in `claude-code/cli-pin.json`), run offline by `generate.sh` in an empty synthetic home. All inputs are made up; the files are kept byte for byte. `upgrade_state_test.go` reads them with the current source.

After a release, verify the archive against the pin, add its folder alongside the older ones and update the selection and expected values in `upgrade_state_test.go`.

```sh
sh generate.sh /path/to/released/modelplan "$PWD/vX.Y.Z"   # needs GNU date
```
