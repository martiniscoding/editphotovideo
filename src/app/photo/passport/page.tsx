import type { Metadata } from "next";
import IdPhoto from "../../../components/tools/IdPhoto";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Passport, Visa & Exam Form Photo Maker",
  description:
    "Crop a photo to passport, visa or exam-form size, check it against the usual head-size and eye-line rules, meet the upload size limit and print a sheet. Free, in your browser, nothing uploaded. The measurements are the commonly used ones — check the official notification before you submit.",
  alternates: { canonical: "/photo/passport/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/passport/",
    title: "Passport, Visa & Exam Form Photo Maker — Free, No Upload",
    description:
      "Passport and visa sizes, UPSC/SSC/IBPS/NEET photo and signature budgets, print sheets. Everything runs on your device.",
  },
  robots: { index: true, follow: true },
};

export default function PassportPhotoPage() {
  return (
    <>
      <IdPhoto />
      <ToolGuides path="/photo/passport/" />
    </>
  );
}
