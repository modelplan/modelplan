#!/usr/bin/perl
# SPDX-License-Identifier: MIT
# gui-watchdog.pl <seconds> <command> [args...]
# Runs the command in its own session (process group) and stops the WHOLE group (swift test, xctest and anything they
# spawned) when it is still running after <seconds>: SIGTERM, then SIGKILL five seconds later. Exit status: 142 when the
# deadline stopped it, otherwise the command's own status (128 + signal when it died of one). Killing the group closes
# every copy of the output pipe, so a downstream `tee` ends with it. Used by the trusted-mac GUI leg step.
# When a test process of the command ended by a signal on a hosted Mac, its crash report is kept (#3033): see keep_crash.
use strict;
use warnings;
no warnings 'exec';
use POSIX qw(setsid WNOHANG);
use JSON::PP;

my $deadline = shift @ARGV;
die "usage: gui-watchdog.pl <seconds> <command> [args...]\n" unless defined $deadline && $deadline =~ /^\d+$/ && @ARGV;

my $began = time;
my $commit = $ENV{GUI_COMMIT} // $ENV{GITHUB_SHA};
if ($commit && $ENV{RUNNER_TEMP}) {
    my $file = "$ENV{RUNNER_TEMP}/app-integration-runner.log";
    if (!-e $file && open my $out, '>', $file) {
        print $out "Commit: $commit\n";
        print $out "Runner: ", join(' ', map { $ENV{$_} // 'unknown' } qw(RUNNER_ENVIRONMENT ImageOS ImageVersion)), "\n";
        print $out "Agent: ", $ENV{RUNNER_VERSION} // 'unknown', "\n";
        print $out scalar `sw_vers`, scalar `xcodebuild -version` if $^O eq 'darwin';
        close $out;
    }
}
my $pid = fork();
die "fork: $!\n" unless defined $pid;
if (!$pid) {
    setsid();
    exec { $ARGV[0] } @ARGV;
    print STDERR "gui-watchdog: cannot run $ARGV[0]: $!\n";
    POSIX::_exit(127);
}

$SIG{ALRM} = sub {
    if (my $file = $ENV{GUI_TIMEOUT_FILE}) {
        # Measure PR inactivity at the deadline, before sampling or shutdown.
        if (open my $out, '>', $file) { print $out time; close $out; }
    }
    sample_group($pid);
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
if ($status) { eval { keep_crash(); 1 } or print STDERR "gui-watchdog: the crash report could not be read: $@"; }
exit(($status & 127) ? 128 + ($status & 127) : $status >> 8);

# The sampler runs outside the test group. Even a stuck ps or sample must leave
# time for the watchdog to stop the tests and for Actions to upload the logs.
sub sample_group {
    my ($group) = @_;
    my $temp = $ENV{RUNNER_TEMP};
    return unless ($ENV{RUNNER_ENVIRONMENT} // '') eq 'github-hosted' && $temp;
    my $worker = fork();
    return unless defined $worker;
    if (!$worker) {
        setsid() or POSIX::_exit(1);
        my $path = "$temp/app-integration-sample-$group.log";
        open STDERR, '>', "$temp/app-integration-sampler-$group.log" or POSIX::_exit(1);
        open STDOUT, '>&', STDERR or POSIX::_exit(1);
        my @rows = `ps -ax -o pid=,pgid=,comm=`;
        my $target = $group;
        for (@rows) {
            next unless /^\s*(\d+)\s+(\d+)\s+.*\bxctest\s*$/ && $2 == $group;
            $target = $1;
            last;
        }
        print STDERR "Sampling PID $target in test group $group\n";
        exec 'sample', $target, '1', '-file', $path;
        print STDERR "sample: $!\n";
        POSIX::_exit(1);
    }
    my $until = time + 4;
    while (time < $until) {
        return if waitpid($worker, WNOHANG) != 0;
        select undef, undef, undef, 0.1;
    }
    kill 'KILL', -$worker;
    kill 'KILL', $worker;
    waitpid($worker, 0);
}

# The step's log says "unexpected signal code"; macOS writes the report some 15 seconds later. Only a report of the app
# integration tests' own process that began during this command is taken: it goes to $RUNNER_TEMP/app-integration-crash-*.log,
# which the GUI leg uploads with its test log, and the frames of the thread that crashed go to the output.
sub keep_crash {
    my ($temp, $home) = @ENV{qw(RUNNER_TEMP HOME)};
    return unless ($ENV{RUNNER_ENVIRONMENT} // '') eq 'github-hosted' && $temp && $home;
    sleep 1; # tee writes the last lines
    my @logs = $ENV{GUI_TIMEOUT_FILE} ? ("$temp/pr-gui/batch.log") : glob("'$temp'/app-integration-*.log");
    return unless ($status & 127) || grep { -f && (stat _)[9] >= $began && slurp($_) =~ /unexpected signal code/ } @logs;
    my @reports;
    for (1 .. $ENV{GUI_CRASH_WAIT_S} // 45) {
        @reports = grep { (stat $_)[9] >= $began && slurp($_) =~ /\bModelPlanAppIntegrationPackageTests\b/ }
            glob("'$home'/Library/Logs/DiagnosticReports/xctest-*.ips");
        last if @reports;
        sleep 1;
    }
    print "gui-watchdog: a test process ended by a signal and macOS wrote no crash report in time\n" unless @reports;
    for my $report (@reports) {
        my $text = slurp($report);
        my ($name) = $report =~ m{([^/]+)\.ips$};
        open my $out, '>:raw', "$temp/app-integration-crash-$name.log" or die "$name: $!\n";
        print $out $text;
        close $out or die "$name: $!\n";
        my (undef, $body) = split /\n/, $text, 2; # the first line is a header of its own
        my $crash = decode_json($body);
        print "Crash report $name: $crash->{exception}{type} $crash->{exception}{signal}\n";
        for my $thread (grep { $_->{triggered} } @{ $crash->{threads} }) {
            for my $frame (@{ $thread->{frames} }) {
                my $image = $crash->{usedImages}[ $frame->{imageIndex} ]{name} // '?';
                my $line = $frame->{sourceLine} ? " ($frame->{sourceFile}:$frame->{sourceLine})" : '';
                print "  $image  ", $frame->{symbol} // '?', "$line\n";
            }
        }
    }
}

sub slurp {
    open my $in, '<:raw', $_[0] or return '';
    local $/;
    return <$in> // '';
}
