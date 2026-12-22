# A hub and its computers: names, answers, ownership

Status: Built

**Built** (2026-12-21).

- A computer's id for browsers (`machines[].id`, `?machine=`) is its device
  id, the same after a hub restart. The connection has its own key (`t1`),
  used only in `/tunnel/{key}/...` paths.
- `/tunnel/{key}/reply`, `/notify` and `/close` work only for the computer
  that opened that connection.
- Of a computer's answer, the browser gets only the headers that describe the
  content, plus a `Content-Security-Policy` with `sandbox` and `nosniff`.
- A session stays with the computer that has it while that one lists it.
- A request that names no computer goes to the only one connected. With
  several, reads go to the first and changes get 409.
- The Web UI keeps the chosen computer while it is offline and shows it so.
- Each listed session names its computer (`machine_id`). Computers that share
  a name show the start of their id after it (`mac · 221c`).
