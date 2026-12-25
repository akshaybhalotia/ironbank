// Declare the files that build.ts bundles, which TypeScript cannot see.
// - The SVG files in client/assets/icons and illustrations, as text.
// - The stylesheets that a module imports for their side effect.
declare module '*.svg' {
  const text: string;
  export default text;
}
declare module '*.css';
