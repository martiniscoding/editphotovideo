import type { ReactNode } from "react";
import Nav from "../Nav";
import Footer from "../Footer";

/* The chrome every content page shares. Kept as a component rather than a
   route layout because /authors/ lives outside /blog/ but reads as the same
   section. */
export default function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <Nav />
      <main id="main" className="flex-1">
        {children}
      </main>
      <Footer />
    </>
  );
}

/** Standard page gutter, matching the landing page's 1280px measure. */
export function Container({
  children,
  narrow = false,
}: {
  children: ReactNode;
  narrow?: boolean;
}) {
  return (
    <div
      className={`mx-auto w-full px-5 sm:px-8 ${narrow ? "max-w-[760px]" : "max-w-[1280px]"}`}
    >
      {children}
    </div>
  );
}
