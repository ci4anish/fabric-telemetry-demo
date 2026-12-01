# UX drafts

Static drafts of the Machines page (PRD section 9), exported from the design canvas. They are design references, not code to ship: the markup is a design-tool format (`<x-dc>`, `{{ holes }}`, `<sc-for>`), with the sample data in each file's `renderVals()`.

| File | State |
|---|---|
| `1-run-in-this-tab.dc.html` | a simulation is running in this tab on its own site: run bar, disturbances, simulated floor (Orders → Operators → Machines → Gateways), API strip, Steelview band |
| (in file 1) | cutter-01's machine row expanded into its timeline: state intervals, counter segments with verdicts, a bad reading greyed, summary with duplicates received and added 0 |
| `2-start.dc.html` | no site in the URL: scenario picker + Start (creates a new site) |

Take from them: layout, hierarchy, copy, colours and type (IBM Plex Sans / Mono; blue `#1D5FD1` running/live, orange `#C2410C`/`#F0A25A` stale and link cut, purple for unavailable, warm `#FBF7F1` for the simulated world, white for the server's view, near-black `#14181F` for the API strip).

Changed after review: one site per browser tab instead of one global run (the "run in another browser" screen is gone, PRD 10.3); no "shift time" clock (every timestamp is real, PRD 10.1), the speed toggle is "Real pace / Fast ×60", and the "session open 22 h" badge is not shown (it cannot occur in a demo run, PRD 4.3).

Not drawn yet: a site opened without a running simulation (reload or shared link: server state going stale + "Start new"), machines in `NO DATA`, the banner when the SSE connection drops, and the motion itself (described in PRD 9.2 and the implementation plan, step 8.4).
