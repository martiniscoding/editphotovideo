import type { Metadata } from "next";
import Filters from "../../../components/tools/Filters";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Photo Filters Online — 29 Looks on Your Own Photo",
  description:
    "Free photo filters online: 29 film, mood, portrait and black-and-white looks previewed on your own photo, each with a strength slider. Add a .cube LUT.",
  alternates: { canonical: "/photo/filters/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/filters/",
    title: "Photo Filters Online — Previewed on Your Own Photo",
    description:
      "Twenty-nine looks rendered on your picture, not a stock swatch, each with a strength slider — plus your own .cube LUT. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function FiltersPage() {
  return (
    <>
      <ToolJsonLd path="/photo/filters/" />
      <Filters />
      <ToolGuides path="/photo/filters/" />
    </>
  );
}
