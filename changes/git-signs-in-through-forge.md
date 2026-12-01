### Changed

- Git signs in for private mirrors through the mounted forge instead of reading GitHub variables of its own. A GitHub mount offers its token, or its App's installation token, under the names the mount gives its variables. With several forges mounted, Git uses the first one that offers a sign-in. A workspace with GitHub variables but no GitHub mount now fetches public repositories only.
