# State written by a release

`v0.5.92/` is the config folder and the store folder that the released `modelplan` v0.5.92 wrote: the published `linux_amd64` archive (SHA-256 `ebfbd72240fbf44b86dc7da6de513e6b5579502ba66bb26cc7ddd040e907c4ea`, as pinned in `claude-code/cli-pin.json`), run offline by `generate.sh` in an empty synthetic home. All inputs are made up; the files are kept byte for byte. `upgrade_state_test.go` reads them with the current source.

After a release, add its folder beside this one and keep the old one:

```sh
sh generate.sh /path/to/released/modelplan "$PWD/vX.Y.Z"   # needs GNU date
```
