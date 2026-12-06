### Fixed

- A card whose only blocker is time no longer has its run declined. When the planner finds that the change cannot be made yet only because of time, such as a release that must be at least a day old, a cooldown, or a stated date or hour, it now replies `wait` with an `until` time. The run waits silently until then, with no comment, notice or card move, and plans again. A time more than 3 days ahead ends the run declined as before, and the reason says the wait would exceed 3 days.
