#!/bin/sh
# One conductor tick, as the JPow schedule's prompt runs it: bring the
# person's repo and the engine up to date in the session workspace, build the
# conductor, and run one tick against the person's repo.
#
#   sh conductor-tick.sh column/factory-exp-cyu
#
# FACTORY_HOME (default ./factory, run from the session workspace) holds:
#   person/  the person's repo, at its default branch
#   engine/  this repo, at factory.yaml's engine_ref
#   bin/     the conductor
#   state/   each run's recipe copy and turn files
set -eu

main() {
	person=${1:?usage: conductor-tick.sh OWNER/REPO}
	home=${FACTORY_HOME:-$PWD/factory}
	mkdir -p "$home/bin" "$home/state"
	sync_repo "$person" "$home/person" HEAD
	engine=$(setting engine_repo)
	ref=$(setting engine_ref)
	sync_repo "$engine" "$home/engine" "$ref"
	# -o: a plain `go build ./conductor/cmd/conductor` would write ./conductor,
	# which is the package's directory.
	(cd "$home/engine" && go build -o "$home/bin/conductor" ./conductor/cmd/conductor)
	"$home/bin/conductor" tick -repo "$home/person" -state "$home/state"
}

# setting reads a top-level key of factory.yaml, which keeps its keys flat
# for this.
setting() {
	v=$(sed -n "s/^$1: *\([^ #]*\).*/\1/p" "$home/person/factory.yaml")
	[ -n "$v" ] || { echo "factory.yaml: $1 is not set" >&2; exit 1; }
	echo "$v"
}

# sync_repo clones a GitHub repo if it is not there yet, then checks out the
# latest ref.
sync_repo() {
	[ -d "$2/.git" ] || git clone -q "https://github.com/$1.git" "$2"
	git -C "$2" fetch -q origin "$3"
	git -C "$2" checkout -q --detach FETCH_HEAD
}

# On one line, so the shell has read the exit before main updates this
# file's own checkout.
main "$@"; exit
