#!/usr/bin/perl
# SPDX-License-Identifier: MIT
# gui-watchdog.pl <seconds> <command> [args...]
# Runs the command in its own session (process group) and stops the WHOLE group (swift test, xctest and anything they
# spawned) when it is still running after <seconds>: SIGTERM, then SIGKILL five seconds later. Exit status: 142 when the
# deadline stopped it, otherwise the command's own status (128 + signal when it died of one). Killing the group closes
# every copy of the output pipe, so a downstream `tee` ends with it. Used by the trusted-mac GUI leg step.
use strict;
use warnings;
no warnings 'exec';
use POSIX qw(setsid);

my $deadline = shift @ARGV;
die "usage: gui-watchdog.pl <seconds> <command> [args...]\n" unless defined $deadline && $deadline =~ /^\d+$/ && @ARGV;

my $pid = fork();
die "fork: $!\n" unless defined $pid;
if (!$pid) {
    setsid();
    exec { $ARGV[0] } @ARGV;
    print STDERR "gui-watchdog: cannot run $ARGV[0]: $!\n";
    POSIX::_exit(127);
}

$SIG{ALRM} = sub {
    kill 'TERM', -$pid;
    my $until = time + 5;
    sleep 1 while time < $until && kill(0, -$pid);
    kill 'KILL', -$pid;
    waitpid($pid, 0);
    exit 142;
};
alarm $deadline;
waitpid($pid, 0);
alarm 0;
my $status = $?;
exit(($status & 127) ? 128 + ($status & 127) : $status >> 8);
