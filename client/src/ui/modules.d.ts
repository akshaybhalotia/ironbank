// What build.ts bundles that TypeScript can't see: SVG files under client/assets/icons and illustrations, as text,
// and stylesheets imported for their side effect.
declare module "*.svg" {
  const text: string;
  export default text;
}
declare module "*.css";
