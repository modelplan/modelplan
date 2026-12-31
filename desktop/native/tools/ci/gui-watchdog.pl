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
use POSIX qw(setsid);
use JSON::PP;

my $deadline = shift @ARGV;
die "usage: gui-watchdog.pl <seconds> <command> [args...]\n" unless defined $deadline && $deadline =~ /^\d+$/ && @ARGV;

my $began = time;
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
if ($status) { eval { keep_crash(); 1 } or print STDERR "gui-watchdog: the crash report could not be read: $@"; }
exit(($status & 127) ? 128 + ($status & 127) : $status >> 8);

# The step's log says "unexpected signal code"; macOS writes the report some 15 seconds later. Only a report of the app
# integration tests' own process that began during this command is taken: it goes to $RUNNER_TEMP/app-integration-crash-*.log,
# which the GUI leg uploads with its test log, and the frames of the thread that crashed go to the output.
sub keep_crash {
    my ($temp, $home) = @ENV{qw(RUNNER_TEMP HOME)};
    return unless ($ENV{RUNNER_ENVIRONMENT} // '') eq 'github-hosted' && $temp && $home;
    sleep 1; # tee writes the last lines
    return unless grep { -f && (stat _)[9] >= $began && slurp($_) =~ /unexpected signal code/ }
        glob("'$temp'/app-integration-*.log '$temp'/pr-gui/batch.log");
    my @reports;
    for (1 .. $ENV{GUI_CRASH_WAIT_S} // 45) {
        @reports = grep { (stat $_)[9] >= $began && slurp($_) =~ /ModelPlanAppIntegrationPackageTests/ }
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
