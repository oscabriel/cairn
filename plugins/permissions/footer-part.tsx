import type { MouseEvent, ReactNode } from "react";

import styles from "./footer-button.module.css";

const stop = (event: MouseEvent) => {
  event.stopPropagation();
};

export const FooterPart = ({ children }: { readonly children: ReactNode }) => (
  <span className={styles.part} onClick={stop} role="presentation">
    {children}
  </span>
);
