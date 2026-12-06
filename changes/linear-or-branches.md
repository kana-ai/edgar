### Fixed

- A Linear feed with `assigned: 'me'` and `teams` no longer reads cards assigned to other people of those teams. Since the feed also reads the cards Edgar's runs still work on, Linear was given the mount's conditions side by side inside an "or", and it matched more than all of them together: cards of the team assigned to someone else came back. The feed now spells those conditions as an explicit "and", which Linear matches exactly. The same holds for the comment sweep and for feeds with both `teams` and `label`.
