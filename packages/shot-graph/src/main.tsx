import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ShotGraphApp } from "./ShotGraphApp";
import "./global.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ShotGraphApp />
  </StrictMode>,
);
