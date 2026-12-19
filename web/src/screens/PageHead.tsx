// Шапка сторінки квартири й оренди: фото на всю ширину і картка з адресою й фактами, що на нього наїжджає.

import type { ReactNode } from "react";

import type { Photo } from "../api/client";
import { PhotoSlider, type PhotoSource } from "./Photos";

export type Fact = { label: string; value: string };

export function PageHead({
  photos,
  source,
  chip,
  aside,
  badge,
  title,
  facts,
  empty,
  heroAction,
  sub,
  titleAside,
  children,
}: {
  photos: Photo[];
  source: PhotoSource;
  chip: ReactNode;
  aside?: ReactNode;
  /** Маленький значок праворуч у рядку статусу (напр. щиток власності квартири). */
  badge?: ReactNode;
  title: string;
  facts: Fact[];
  /** Що показати замість фото, коли їх немає (напр. «Додати фото» власнику). */
  empty?: ReactNode;
  /** Кнопка поверх фото (напр. «Фото · 4» власнику — керувати фото). */
  heroAction?: ReactNode;
  /** Рядок під адресою (напр. район) — переноситься, а не вилазить за екран. */
  sub?: string | null;
  /** Праворуч від адреси (напр. кільце анкети з олівцем). */
  titleAside?: ReactNode;
  /** Під фактами (напр. анкета коротко). */
  children?: ReactNode;
}) {
  const hero = photos.length > 0;
  return (
    <>
      {hero ? (
        <div className="page-hero">
          <PhotoSlider photos={photos} source={source} compact />
          {heroAction}
        </div>
      ) : (
        empty
      )}
      <section className={`card page-head${hero ? " over-photo" : ""}`}>
        <div className="page-head-top">
          {chip}
          {aside && <span className="hint small">{aside}</span>}
          {badge}
        </div>
        <div className="page-head-title">
          <div>
            <h1>{title}</h1>
            {sub && <p className="page-head-sub">{sub}</p>}
          </div>
          {titleAside}
        </div>
        {facts.length > 0 && (
          <dl className="facts">
            {facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {children}
      </section>
    </>
  );
}
