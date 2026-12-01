### Added

- Admins can invite people by email, in Settings › Members or with `edgar invitations send`, and see and revoke the invitations still waiting. An invitation gives one workspace role and waits `[access] invitation_days` days (7 unless set, at most 7). The person accepts it by signing in with that verified email before it expires; the workspace's membership checks are asked first. Sending again replaces the invitation with a fresh expiry. Someone who is already a member gets a new role in Members instead. Sending, revoking and accepting an invitation are written to the audit log.
