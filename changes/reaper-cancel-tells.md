### Fixed

- A pending run cancelled while a worker held it now tells its card thread, as every other cancelled run does. Before, the pass that cancels such runs ended them without a notice.
