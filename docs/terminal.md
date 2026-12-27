# Integrated terminal

In Ash Desktop and the browser, a terminal's **view**, **screen**, and **process**
have different lifetimes. Moving a terminal from the panel to the editor changes
the view. The screen keeps its text and scrollback, even after the shell exits.

## Who controls a session

The workbench manages terminal tabs, panes, focus, and the screen. For a shell
session, the execution host starts the process and reports its state. The
workspace folder determines which host supplies the shell, environment, and
filesystem. A path printed by a remote shell refers to the remote filesystem.

An embedding application can provide a read-only output stream. An extension can
provide an interactive terminal and handle input itself. In both cases the
provider controls the session. Input, resizing, and recovery depend on the
capabilities it offers.

## Session lifetime and recovery

| Action                                            | Effect on a shell session                                                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Hide the panel or move a terminal into the editor | The same shell keeps running with its screen and history intact.                                                              |
| Split a terminal                                  | The new pane starts a separate shell using the original launch settings and current directory when available.                 |
| Reload a Desktop window or reconnect              | If the terminal host still has the process, Ash can reattach to it. Older output may be missing.                              |
| Lose the browser connection                       | The shell belongs to that connection and ends with it.                                                                        |
| Close the last view of a terminal                 | Once the user confirms any close prompt, Ash ends the shell session.                                                          |
| Restore after quitting Desktop                    | If session restoration is enabled, Ash can show saved output and start a new shell. Previous commands and jobs do not resume. |

Only the execution host can confirm that a process is still running. Ash does
not replay unconfirmed input on reconnect because the shell may already have
acted on it.

## Input and execution

Pending input stays tied to the selected terminal and its current process.
For example, switching terminals during a paste confirmation cancels the
paste, even if the user switches back.

Shell integration can identify commands, working directories, and exit status.
Ash uses this information for navigation and history. A command printed on
screen gives an agent no permission to run it. Agent tools follow the same
approval rules whether a terminal is visible or hidden.

Attaching terminal output to Chat captures a snapshot. Later output and edits
to the selection leave the draft unchanged. The attachment gives Chat no
control over the shell.
