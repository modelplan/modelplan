#!/bin/sh
here=$(dirname "$0")
host_status() { :; }
hook_current() {
  [ -f "$state/hook-ran" ] && grep -q " def=$(hook_definition)$" "$state/hook-ran"
}
. "$here/setup-core.sh"
