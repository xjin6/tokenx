export function LogoMark({ className = "" }) {
  return (
    <img
      className={className}
      src={import.meta.env.BASE_URL + "brands/tokenx.svg"}
      alt="TokenX"
    />
  );
}

export function LogoWordmark({ className = "" }) {
  return (
    <img
      className={className}
      src={import.meta.env.BASE_URL + "brands/tokenx-wordmark.svg"}
      alt="TokenX"
    />
  );
}

export function BrandIcon({ service, className = "" }) {
  const key = typeof service === "string" ? service : service.key;
  return (
    <img
      className={"brand-icon brand-icon-" + key + (className ? " " + className : "")}
      src={import.meta.env.BASE_URL + "brands/" + key + ".png"}
      alt=""
      aria-hidden="true"
    />
  );
}

export function ArrowIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 10h11M11 6l4 4-4 4" />
    </svg>
  );
}

export function DownloadIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 3v9m0 0 4-4m-4 4L6 8M4 16h12" />
    </svg>
  );
}
