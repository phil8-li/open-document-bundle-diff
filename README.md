# Open Document Bundle Diff

Compare versioned manifests by stable item identity while preserving uncertainty about incomplete listings.

Release managers compare build attachments. Editors compare publishing packages where names recur, items move and access can disappear between exports.

## Run locally

Node.js 22.12+ or 24. No accounts, paid APIs, model or runtime dependencies. This is a reference implementation with open work. The private npm flag prevents accidental registry publication.

~~~sh
npm test
node example.mjs
npm pack
~~~

Install the resulting tarball in a separate ESM project with npm install /absolute/path/to/open-document-bundle-diff-0.1.0.tgz. Import using the package name. No npm registry availability is implied.

~~~js
import {compare} from 'open-document-bundle-diff'
const before={scope:'demo',bundle:'release',version:'1',complete:true,
  items:[{id:'manual',label:'Manual.pdf',content:'revision-a'}]}
console.log(compare(before,{...before,version:'2',complete:false,items:[]}))
~~~

compare(before, after) indexes both manifests by caller-assigned stable IDs. Iterate the union in JavaScript default string sort order. Emit replacement before rename for a doubly changed ID. Completeness of the missing side controls whether absence is known. Output contains only the global coverage bit, IDs and change kinds.

Expected O(n log n) time and O(n) space. content is a provider-supplied stable content revision key, not file bytes or a filename. Equal keys cannot prove independent files identical. The caller establishes ordering, scope and stable identifiers. Labels are metadata. No filesystem access or inferred deduplication.



## Start contributing

Read [AGENTS.md](AGENTS.md), [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), [testing](docs/TESTING.md) and [roadmap](docs/ROADMAP.md). See the [API](index.d.ts). [MIT](LICENSE).
