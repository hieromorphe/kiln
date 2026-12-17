import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Studio } from "@/composer/Studio";
import "@/styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Kiln could not find its window.");

createRoot(root).render(
  <StrictMode>
    <Studio />
  </StrictMode>,
);
