# ash-terminal

`ash-terminal` interprets program output for command transcripts and interactive
terminal screens.

## Command transcripts

`resolve_command_output` gives the text left on each line after a program
rewrites it. For example, a progress indicator that prints `10%\r90%` leaves
`90%` in the transcript. Each line is independent, so this works for progress
updates but cannot capture a program that moves the cursor between lines.

## Interactive screens

`TerminalCore` tracks the screen, cursor, and scrollback as output arrives.
It can represent a full-screen application that redraws earlier lines and
restores the previous screen when it exits.

The host manages the process and its pseudoterminal (PTY). When a program
queries the terminal, `TerminalCore` generates the reply and the host sends
it back through the same PTY.
