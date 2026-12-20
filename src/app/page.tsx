import type { Metadata } from "next";
import Nav from "../components/Nav";
import Hero from "../components/Hero";
import Capabilities from "../components/Capabilities";
import HowItWorks from "../components/HowItWorks";
import FreeSection from "../components/FreeSection";
import Faq from "../components/Faq";
import CtaBand from "../components/CtaBand";
import Footer from "../components/Footer";
import { FAQ } from "../components/faqData";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

// Mirrors the visible FAQ section exactly; Google requires the two to match.
const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "@id": "https://editphotovideo.com/#faq",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

export default function Home() {
  return (
    <>
      <Nav />
      <main id="main" className="flex-1">
        <Hero />
        <Capabilities />
        <HowItWorks />
        <FreeSection />
        <Faq />
        <CtaBand />
      </main>
      <Footer />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
    </>
  );
}
