### Changed

- A review that stopped, such as one whose fix failed its checks or was refused, is no longer announced as a review done in the request channel or by email. The person who asked for it hears that it stopped and why, where they hear about finished runs, instead of "It finished". The pull request still says why.

### Fixed

- A review whose fixer refused in many words, or whose fix failed many checks, failed before it was posted. It is posted now, with the reason cut to 1,000 characters.
