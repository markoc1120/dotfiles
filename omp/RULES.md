# Commit messages

Before committing, check the repository's instructions and recent commit subjects. Follow its established subject convention. In a new repository, or if there is no clear convention, use `feat:`, `fix:`, or `bug:` as appropriate, followed by a short, plain-language description of the change (for example, `fix: restore focus after closing the diff viewer`).

Write one subject line only. Do not add a commit body, bullet points, or a trailing period unless the user or repository instructions explicitly require them.

## MCP tools

- **Context7:** Resolve the library ID, then query its docs for version-specific APIs, setup, and migrations when the repo doesn’t already answer the question.
- **Grep.app** (`grep`): Search public GitHub repos for real usage examples when local code has none. Use library docs for guarantees. Search with public API names, not private code or secrets.
- **javadocs.dev** (`javadocs`): Look up Javadoc, library source, and latest versions for Maven Central artifacts in Java, Kotlin, or Scala projects.
