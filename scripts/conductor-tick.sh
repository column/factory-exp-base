#!/bin/sh
# One conductor tick, as the JPow schedule's prompt runs it: bring the
# person's repo and the engine up to date in the session workspace, build the
# conductor, make sure a watcher is running, and run one tick against the
# person's repo.
#
#   sh conductor-tick.sh column/factory-exp-cyu
#
# FACTORY_HOME (default ./factory, run from the session workspace) holds:
#   person/  the person's repo, at its default branch
#   engine/  this repo, at factory.yaml's engine_ref
#   bin/     the conductor
#   state/   each run's recipe copy and turn files, watch.pid and watch.log
set -eu

main() {
	person=${1:?usage: conductor-tick.sh OWNER/REPO}
	home=${FACTORY_HOME:-$PWD/factory}
	mkdir -p "$home/bin" "$home/state"
	# The watcher reads person/ in its passes, so check it out under the lock
	# a pass holds: a pass never sees a recipe half-written.
	locked sync_repo "$person" "$home/person" HEAD
	engine=$(setting engine_repo)
	ref=$(setting engine_ref)
	sync_repo "$engine" "$home/engine" "$ref"
	# -o: a plain `go build ./conductor/cmd/conductor` would write ./conductor,
	# which is the package's directory. Build beside the binary and move it in
	# only when it changed: the watcher restarts into a new file, never a
	# half-written one.
	bin=$home/bin/conductor
	(cd "$home/engine" && go build -o "$bin.new" ./conductor/cmd/conductor)
	if cmp -s "$bin.new" "$bin"; then rm "$bin.new"; else mv -f "$bin.new" "$bin"; fi
	watcher
	"$bin" tick -repo "$home/person" -state "$home/state"
}

# watcher starts `conductor watch` in the background unless one is alive.
# It applies answers and stops within seconds; ticks are the fallback when
# it isn't running. Its output must not hold this turn's stdout open, and
# setsid, where there is one, keeps it out of the turn's process group.
watcher() {
	pid=$(cat "$home/state/watch.pid" 2>/dev/null || true)
	if [ -n "$pid" ] && ps -p "$pid" -o args= 2>/dev/null | grep -q 'conductor watch'; then
		echo "watcher: running as pid $pid"
		return
	fi
	set -- nohup "$bin" watch -repo "$home/person" -state "$home/state"
	if command -v setsid >/dev/null; then set -- setsid "$@"; fi
	"$@" </dev/null >>"$home/state/watch.log" 2>&1 &
	echo "watcher: started, logging to $home/state/watch.log"
}

# locked runs a command holding state/tick.lock, the flock every conductor
# pass takes, where the box has flock(1). Like a tick, it waits up to a
# minute. fd 9 is closed after, so the watcher started next doesn't inherit
# the lock.
locked() {
	if ! command -v flock >/dev/null; then
		"$@"
		return
	fi
	exec 9>>"$home/state/tick.lock"
	flock -w 60 9 || echo "tick.lock: still held after a minute; going ahead" >&2
	"$@"
	exec 9>&-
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
