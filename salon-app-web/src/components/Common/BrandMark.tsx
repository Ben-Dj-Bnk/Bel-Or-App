interface BrandMarkProps {
  className: string;
}

export const BrandMark = ({ className }: BrandMarkProps) => (
   <span className={`brand-mark ${className}`} aria-hidden="true">
    <img className="brand-mark-light" src="/app-icon.png" alt="" />
    <img className="brand-mark-dark" src="/app-icon.png" alt="" />
   </span>
);