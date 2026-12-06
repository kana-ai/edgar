### Changed

- The email extension sends a person's own notices, such as a review done or a finished run, to its `to` addresses with the person named in the subject, instead of to the address the person signed in with, so nobody outside `to` ever gets mail from EDGAR. Set `personal: 'self'` on the mount to mail people directly as before. The test email in Settings › Notifications goes to the same place and says where it went.
