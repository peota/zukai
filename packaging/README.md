# Packaging

Manifests for package managers. Each one points at the installers on the
GitHub release, so update the version and SHA256 hashes for every release.

Get a hash with `sha256sum <file>` (winget wants it in upper case).

`arch/PKGBUILD` is different: the release workflow builds the Arch package
from it, so it needs no manual step.

## winget

`winget/manifests/p/Peota/Zukai/<version>/` mirrors the layout of
[microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs). To submit:

```sh
winget validate --manifest packaging/winget/manifests/p/Peota/Zukai/0.2.0
winget install --manifest packaging/winget/manifests/p/Peota/Zukai/0.2.0   # local test
```

Then copy the folder into a fork of `microsoft/winget-pkgs` at the same path
and open a pull request. After the first version is accepted,
[`wingetcreate update`](https://github.com/microsoft/winget-create) or the
`vedantmgoyal9/winget-releaser` action can submit later releases.

## Homebrew

The official `homebrew/cask` repository only takes notable projects, so start
with your own tap: create a public repo named `peota/homebrew-tap` and copy
`homebrew/Casks/zukai.rb` into its `Casks/` folder. People can then install with:

```sh
brew install --cask peota/tap/zukai
```

Check it with `brew audit --cask --new peota/tap/zukai` and
`brew style --fix peota/tap/zukai`.
