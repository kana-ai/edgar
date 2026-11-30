### Fixed

- A remote step that is looked up after a call ran past its limit now waits for that call to settle first, so the lookup can no longer read "absent" while the call is still in flight and the step send a second time. A delivery row sent again after its send ran out of time waits the same way. An answer that comes after the limit is logged with its key and never applied. An idempotent step still sends again at once, which its key makes safe.
- A notifier or other sender that throws instead of returning an error no longer stops its delivery loop for good. Its row now fails with `error_delivery_threw`, and the loop goes on with the next rows.
