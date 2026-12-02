### Fixed

- One log error no longer splits into two incidents because of the length of a number in it. A number of 8 or more digits, such as an id, used to read as hex while a shorter one read as a number, so `Message (1): ...` and `Message (170459560): ...` were two incidents. Every bare number is now one placeholder, and only a run of 8 or more hex characters that holds a letter, or starts with `0x`, reads as hex. An incident whose lines held such long numbers gets a new fingerprint once, so a decline of its old fingerprint no longer applies to it.
