# How the project is run

**Owner.** [skep13](https://github.com/skep13) owns the repository, hosts the public Annex network and
has the final say. Decisions about names, look and direction are written down in
[docs/DECISIONS.md](docs/DECISIONS.md), so nobody has to guess.

**Contributors.** Anyone whose pull request is merged. They are listed in the
[README](README.md#contributors).

**Maintainers.** Contributors the owner has given write access. They review and merge pull requests.
People are asked after a run of good changes and helpful reviews. Access is taken away if it isn't used
for a year, or for breaking the [code of conduct](CODE_OF_CONDUCT.md).

## How changes are made

1. Small fixes: open a pull request.
2. Anything that adds a feature, a dependency or a new service: open an issue first.
3. Checks must pass, and someone other than the author reviews it. The owner may merge their own work.
4. When people disagree, the owner decides and writes down why.

AI assistants work on this repository. What they write is reviewed and tested like anyone else's, and
the person who opens the pull request is responsible for it.

## The public Annex network

The network at network.roomofais.xyz is one copy of the code in [`network/`](network/), run by the
owner. The host approves tools for the shop, deals with reports and can hide content or block accounts
that break the [terms](https://network.roomofais.xyz/terms). Anyone may run their own copy under the
[Apache 2.0 licence](LICENSE), with their own terms and privacy policy.
