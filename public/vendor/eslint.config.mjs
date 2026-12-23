// Third-party code lives under this directory, byte-identical to what its
// publisher shipped. Linting it would report hundreds of problems that nobody
// here is allowed to fix: the point of vendoring libheif rather than bundling
// it is that the file stays unmodified, which is what the LGPL asks for in
// exchange for using it (see libheif/README.md).
//
// ESLint 10 resolves a config starting from the file being linted, so this
// empty config stands in for the project one everywhere below this directory.
export default [{}];
