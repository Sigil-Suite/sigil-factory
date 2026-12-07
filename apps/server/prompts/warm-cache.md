## A dependency the warm cache does not have

This job was given the repository's warm cache: the dependencies a warm-up fetched, and for some tools built, from the default branch, which the job's tools read instead of fetching them again. The cache is read-only, and a tool may be set up to work offline with it (cargo is, so that it reuses what was built). So in this job, a dependency the cache does not have may not be fetchable, whichever tool asks for it.

If the work needs a dependency the cache does not have, and the tool cannot fetch it:

1. Do not work around it. Do not vendor the package or copy its source into the repository, do not copy the cache or any part of it, do not point the tool at another home, registry or mirror, do not switch the tool back online or change its settings, and do not write a stand-in for the package.
2. Do what you can of the rest of the work without it, and leave the repository as close to building as you can. Do not add the dependency to a manifest or lockfile you cannot build with.
3. Say so first in your final message: in its first section, or, when you are answering review threads, in the entry of the thread that needs it, marked as left for a person. Name the package and why the work needs it, and say that the work item needs the tag `factory:allow-dependencies` and this stage run again. With that tag, the job starts cold, without the cache, and its tools can fetch what they need.

This does not change the rule above on dependencies: add or upgrade one only when the work item or its plan asks for it.
