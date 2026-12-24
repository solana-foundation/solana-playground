# Spec Delta

## MODIFIED Requirements

### Requirement: The sandbox loads within a bounded time

If the sandbox's frame is still loading 15 seconds after `run` or `test`
starts it, the terminal SHALL say that the runtime is still loading, and the
command SHALL keep waiting. If the frame is still loading 60 seconds after
the start, the command SHALL fail with an error saying that the runtime did
not load and to check the network, and SHALL log the failure as a warning. If
one of the sandbox's scripts does not download, the command SHALL fail at
once with an error naming the script's path and saying to check the network,
logged as a warning. If the frame loaded something other than the sandbox's
page (an offline or error page), the command SHALL fail 2 seconds after the
frame's load with an error saying that the runtime page did not load and to
check the network, logged as a warning. If the sandbox's page loaded and did
not report ready within 2 seconds of the frame's load, the command SHALL then
fail, and if its code threw before it reported ready, the command SHALL fail
at once; either way with an error saying that the runtime did not start,
carrying the sandbox's own error text when there is one, logged as an error.

#### Scenario: The sandbox page fails to load (manual)

- **WHEN** the sandbox page's request never completes and `run` is started
- **THEN** after 15 seconds the terminal says the runtime is still loading,
  after 60 seconds it says the runtime did not load and to check the network,
  and the command ends

#### Scenario: A runtime script that does not download fails the run at once

- **WHEN** the request for the sandbox's script fails and `run` is started
- **THEN** the terminal says the runtime could not download that script, well
  before 15 seconds, and the command ends

#### Scenario: A runtime slow to load is waited for, with a notice

- **WHEN** the sandbox's script arrives 17 seconds after `run` is started
- **THEN** the terminal says it is still loading the runtime,
  and the client then runs to the end

#### Scenario: A runtime that loaded and did not start fails the run

- **WHEN** the sandbox's page loads but its script throws before it reports
  ready, and `run` is started
- **THEN** the terminal says the runtime did not start, with the script's
  error text, and the failure is logged as an error
