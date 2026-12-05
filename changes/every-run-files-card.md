# Every run of an item that is no card on its tracker gets a card

A feeder whose `tracker` names another mount now files a card there for every item it starts a run for, not only for findings a machine wrote. A report a person sent through an application is no card on the tracker either, so its run gets one too, and the run's comments and labels go there.

A run started before its feeder named a tracker, or while the tracker was `none`, gets its card on the feeder's next poll while the run is open: the run takes the feeder's tracker and the card is filed once. A finished run and a replay get none. A shared mount's runs count in each project that reads it, by that project's own feeder.

A filed card now moves through the board like the team's own cards: by the feeder's own `statuses`, or else by the `statuses` of the project's feeder of the tracker's mount, so a feeder of findings needs no columns of its own.

The filed card wears the feeder's `label` when it sets one.

A person's item is filed only when the tracker is another kind of system than the feeder, so a second mount of the same tracker never gets a copy of a person's own card. Answers, revisions and parts of a change never get a card of their own; a revision writes to its parent's filed card.

A person's item whose feeder sets `statuses` keeps moving on its own mount, and its filed card moves by the board's states.
