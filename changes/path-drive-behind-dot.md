### Fixed

- A path such as `./C:/Windows` is now refused wherever EDGAR checks that a path stays inside a checkout, as `C:/Windows` already was. Before, the leading `./` hid the drive letter from the check.
