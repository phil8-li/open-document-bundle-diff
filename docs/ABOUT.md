# About

## The problem

A new listing of a shared folder lacks a manual that was there last month. Most diff tools report a deletion. Often the folder was just unreadable, and next month the manual is back. Someone has already chased a deletion that never happened, or signed off on one that did.

## What this does

Open Document Bundle Diff compares listings by stable ID and keeps three outcomes apart: changed, removed, and not known. Each unknown says which gap in the evidence caused it.

## What it doesn't do

- It doesn't compare text inside files. Use [jsdiff](https://github.com/kpdecker/jsdiff) on the files it marks as replaced.
- It doesn't fetch files, manage permissions or store history.
- It doesn't guess that two files are the same. It can suggest matches, and a person decides.
- It doesn't match the pages of a translation. A [prototype](https://github.com/phil8-li/open-document-bundle-diff/blob/main/fixtures/alignment/README.md) was tested and not kept.
- It doesn't approve anything. A result is evidence, not permission to act.

## Status

Version 0.4.0 is a reference implementation, MIT licensed, with no runtime dependencies. It isn't published to npm.
