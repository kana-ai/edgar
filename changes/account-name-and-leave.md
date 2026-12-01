### Added

- You can set the name you go by. `edgar account name --name "Ada Lovelace"`, or `PATCH /v1/account`, stores it on your own account, and `edgar whoami` shows it. A name is 1 to 120 characters once trimmed, with no control characters.
- You can leave a workspace yourself. `edgar account leave`, or `DELETE /v1/account/membership`, sets your grants in `edgar.toml` to `none`, as removing a member does, and retires the model keys you stored. Runs you started keep going and stay in history; a run that paid with one of your keys goes on only if the workspace has a key of its own. The last admin cannot leave. The change to `edgar.toml` applies when edgard restarts.
