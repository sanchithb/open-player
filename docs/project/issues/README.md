# Issue drafts

GitHub issues to file once the repository is published. Each file has YAML front matter (`title`, `labels`) and a Markdown body. File them with:

```sh
node tools/scripts/file-issues.mjs            # dry run: prints the gh commands
node tools/scripts/file-issues.mjs --apply    # creates missing labels and the issues (needs gh, authenticated)
```

After filing, replace the draft's content with a link to the issue.
