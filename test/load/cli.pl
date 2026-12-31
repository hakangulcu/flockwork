#!/usr/bin/perl
# The `claude` and `agy` of the load test: a process as small as it can be (200 of them run at once), which only passes on
# what goes in and out. What it says comes from the test itself (clis.mjs), over the socket named in the file `socket`
# beside this one. A frame is one letter, the length and the bytes.
#   to the test:   H who it is, I input, E end of the input, D what a command printed
#   from the test: O output, X exit code, L a file to hold open, S a command to run
use strict;
use Socket;
use POSIX ();

my ($dir, $name) = $0 =~ m{^(.*)/([^/]+)$};
open(my $f, '<', "$dir/socket") or die "no load test runs\n";
chomp(my $path = <$f>);
close $f;
my $s;
socket($s, PF_UNIX, SOCK_STREAM, 0) && connect($s, sockaddr_un($path)) or die "no load test runs\n";
binmode $_ for $s, *STDIN, *STDOUT;
$SIG{PIPE} = 'IGNORE';

sub put { my ($to, $data) = @_; my $at = 0; while ($at < length $data) { my $n = syswrite($to, $data, length($data) - $at, $at); next if !defined $n && $!{EINTR}; return 0 unless $n; $at += $n } 1 }
sub frame { put($s, $_[0] . pack('N', length $_[1]) . $_[1]) or exit 1 }

my $tty = -t STDIN ? 1 : 0;
if ($tty) {
  my $t = POSIX::Termios->new;
  $t->getattr(0);
  $t->setlflag($t->getlflag & ~(POSIX::ICANON() | POSIX::ECHO() | POSIX::ISIG() | POSIX::IEXTEN()));
  $t->setiflag($t->getiflag & ~(POSIX::ICRNL() | POSIX::IXON()));
  $t->setcc(POSIX::VMIN(), 1);
  $t->setattr(0, POSIX::TCSANOW());
}
# agy makes a log file when it starts: the app takes it for the sign of a new one.
if ($name eq 'agy' && -d (my $cli = "$ENV{HOME}/.gemini/antigravity-cli")) { mkdir "$cli/log"; open(my $log, '>', "$cli/log/cli-" . time . "_$$.log") }
frame('H', join "\0", $name, $$, getppid(), $tty, POSIX::getcwd(), (map { $ENV{$_} // '' } qw(HOME CLAUDE_CONFIG_DIR LOAD_CHAT)), @ARGV);
# As the real ones look in the list of processes. ps shows as many words as there were: perl and this file are two of them.
$0 = join "\0", $name, @ARGV, '';

my ($in, $buf, %held, %out) = (1, '');
while (1) {
  my $r = '';
  vec($r, fileno $s, 1) = 1;
  vec($r, 0, 1) = 1 if $in;
  vec($r, fileno $out{$_}[0], 1) = 1 for keys %out;
  next if select($r, undef, undef, undef) < 0;
  if ($in && vec($r, 0, 1)) {
    if (sysread(STDIN, my $d, 65536)) { frame('I', $d) } else { $in = 0; exit 0 if $tty; frame('E', '') }
  }
  for my $id (keys %out) {
    my ($h, $pid) = @{$out{$id}};
    next unless vec($r, fileno $h, 1);
    next if sysread($h, $out{$id}[2], 65536, length $out{$id}[2]);
    waitpid $pid, 0;
    frame('D', "$id\0" . ($? >> 8) . "\0$out{$id}[2]");
    delete $out{$id};
  }
  next unless vec($r, fileno $s, 1);
  sysread($s, $buf, 262144, length $buf) or exit 1; # the test is over
  while (length $buf >= 5) {
    my ($t, $n) = unpack 'aN', $buf;
    last if length $buf < 5 + $n;
    my $d = substr $buf, 5, $n;
    substr($buf, 0, 5 + $n) = '';
    if ($t eq 'O') { put(*STDOUT, $d) or exit 1 }
    elsif ($t eq 'X') { exit $d }
    elsif ($t eq 'L') { open($held{$d}, '>>', $d) }
    elsif ($t eq 'S') {
      my ($id, $command) = split /\0/, $d, 2;
      pipe(my $from, my $to);
      my $pid = fork;
      if (!$pid) {
        POSIX::setsid(); # no terminal, as the real ones run a command
        close $s;
        open(STDIN, '<', '/dev/null');
        open(STDOUT, '>&', $to);
        open(STDERR, '>&', $to);
        exec '/bin/sh', '-c', $command;
      }
      close $to;
      $out{$id} = [$from, $pid, ''];
    }
  }
}
