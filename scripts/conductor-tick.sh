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
#   engine/  this repo, at the last commit of factory.yaml's engine_ref
#            that passed its checks
#   candidate/  this repo, at the commit being checked
#   bin/     the conductor
#   state/   each run's recipe copy and turn files, watch.pid and watch.log
set -eu

main() {
	person=${1:?usage: conductor-tick.sh OWNER/REPO}
	home=${FACTORY_HOME:-$PWD/factory}
	mkdir -p "$home/bin" "$home/state"
	busy
	# The watcher reads person/ in its passes, so check it out under the lock
	# a pass holds: a pass never sees a recipe half-written.
	locked sync_repo "$person" "$home/person" HEAD
	bin=$home/bin/conductor
	update_engine "$(setting engine_repo)" "$(setting engine_ref)"
	watcher
	"$bin" tick -repo "$home/person" -state "$home/state" -engine "$home/engine"
}

# update_engine moves engine/ and the conductor binary to the latest $2 of
# $1, but only to a commit that builds, vets, passes the conductor's tests
# and has a script that parses. It checks each new commit in candidate/, a
# second checkout, so a bad commit reaches neither engine/, which this script
# runs from, nor bin/. A failure keeps the last good engine and binary (and
# the watcher on it), and leaves the commit, the one still running and the
# end of the output in state/engine-failed for the tick to report. A commit
# that failed isn't checked again: only a new commit on main is, so an idle
# box builds and tests nothing. (To retry a flake, remove engine-failed.)
update_engine() {
	sync_repo "$1" "$home/candidate" "$2"
	commit=$(git -C "$home/candidate" rev-parse HEAD)
	if [ -x "$bin" ] && [ "$commit" = "$(git -C "$home/engine" rev-parse HEAD 2>/dev/null)" ]; then
		return
	fi
	failed=$(sed -n 1p "$home/state/engine-failed" 2>/dev/null || true)
	if [ -x "$bin" ] && [ -n "$failed" ] && [ "${commit#"$failed"}" != "$commit" ]; then
		echo "engine: $failed failed its checks; staying on the last good build until main moves" >&2
		return
	fi
	# Chained with &&: set -e doesn't apply inside a condition. -o: a plain
	# `go build ./conductor/cmd/conductor` would write ./conductor, which is
	# the package's directory.
	if out=$( { cd "$home/candidate" &&
		go build -o "$bin.new" ./conductor/cmd/conductor &&
		go vet ./... &&
		go test ./conductor/... &&
		sh -n scripts/conductor-tick.sh; } 2>&1); then
		sync_repo "$1" "$home/engine" "$2"
		git -C "$home/engine" checkout -q --detach "$commit"
		# Moved in only when it changed: the watcher restarts into a new
		# file, never a half-written one.
		if cmp -s "$bin.new" "$bin"; then rm "$bin.new"; else mv -f "$bin.new" "$bin"; fi
		rm -f "$home/state/engine-failed"
		echo "engine: at $commit"
		return
	fi
	rm -f "$bin.new"
	{
		git -C "$home/candidate" rev-parse --short HEAD
		git -C "$home/engine" rev-parse --short HEAD 2>/dev/null || echo none
		printf '%s\n' "$out" | tail -n 15
	} >"$home/state/engine-failed"
	echo "engine: $commit failed its checks; staying on the last good build" >&2
	printf '%s\n' "$out" | tail -n 15 >&2
	[ -x "$bin" ] || { echo "engine: no good conductor to run yet" >&2; exit 1; }
}

# watcher starts `conductor watch` in the background unless one is alive.
# It applies answers and stops within seconds; ticks are the fallback when
# it isn't running. Its output must not hold this turn's stdout open, and
# setsid, where there is one, keeps it out of the turn's process group.
watcher() {
	pid=$(cat "$home/state/watch.pid" 2>/dev/null || true)
	if [ -n "$pid" ] && ps -p "$pid" -o args= 2>/dev/null | grep -q 'conductor watch'; then
		echo "watcher: running as pid $pid$(cpu "$pid")"
		return
	fi
	set -- nohup "$bin" watch -repo "$home/person" -state "$home/state"
	if command -v setsid >/dev/null; then set -- setsid "$@"; fi
	"$@" </dev/null >>"$home/state/watch.log" 2>&1 &
	echo "watcher: started, logging to $home/state/watch.log"
}

# cpu says how much CPU a process and the children it has reaped (the
# watcher's calls to the app) have used, and for how long it has run.
cpu() {
	[ -r "/proc/$1/stat" ] || return 0
	ticks=$(sed 's/.*) //' "/proc/$1/stat" | awk '{ print $12 + $13 + $14 + $15 }')
	hz=$(getconf CLK_TCK 2>/dev/null || echo 100)
	echo ", $((${ticks:-0} / hz))s of CPU in $(ps -o etime= -p "$1" | tr -d ' ')"
}

# busy lists this box's busiest processes when its load is above its CPU
# count. The load can be the whole machine's, shared with other sessions;
# the list is what this session can see. Names only: arguments can hold
# secrets.
busy() {
	[ -r /proc/loadavg ] || return 0
	read -r load _ </proc/loadavg
	cpus=$(nproc 2>/dev/null || echo 1)
	[ "${load%.*}" -ge "$cpus" ] || return 0
	echo "box: load $load on $cpus CPUs; the busiest processes here:"
	ps -eo pid=,pcpu=,time=,etime=,comm= --sort=-pcpu | head -n 5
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
	[ -d "$2/.git" ] || git clone -q "${FACTORY_GIT:-https://github.com}/$1.git" "$2"
	git -C "$2" fetch -q origin "$3"
	git -C "$2" checkout -q --detach FETCH_HEAD
}

# On one line, so the shell has read the exit before main updates this
# file's own checkout. FACTORY_TICK_LIB=1 only defines the functions, for
# trying them in a scratch directory (FACTORY_GIT points the clones there).
[ -n "${FACTORY_TICK_LIB:-}" ] || { main "$@"; exit; }
