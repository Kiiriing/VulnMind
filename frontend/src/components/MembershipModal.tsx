import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { prefersReducedMotion, useAccount } from "../lib/account";
import type { MemberTier, TierInfo } from "../api/types";
import { DialogShell } from "./Modal";
import { SpotlightCard } from "./reactbits";

const TIER_ORDER: MemberTier[] = ["free", "plus", "pro"];

const PERKS: { key: string; included: Record<MemberTier, boolean> }[] = [
  { key: "membership.perk.checkin", included: { free: true, plus: true, pro: true } },
  { key: "membership.perk.free_model", included: { free: true, plus: true, pro: true } },
  { key: "membership.perk.plus_model", included: { free: false, plus: true, pro: true } },
  { key: "membership.perk.pro_model", included: { free: false, plus: false, pro: true } },
  { key: "membership.perk.personal_api", included: { free: true, plus: true, pro: true } },
  { key: "membership.perk.pet", included: { free: true, plus: true, pro: true } },
];

function FallbackTiers(
  current: MemberTier,
  t: (key: string, vars?: Record<string, string | number>) => string,
): TierInfo[] {
  return TIER_ORDER.map((key) => ({
    key,
    label: key === "free" ? t("tier.free") : key === "plus" ? "Plus" : "Pro",
    current: key === current,
    open: key === "free",
    models: [],
  }));
}

function CheckMark() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 10.5l3.6 3.6L16 5.6" />
    </svg>
  );
}

export function MembershipModal() {
  const { membershipOpen, closeMembership, overview, t, prefs } = useAccount();
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const reduced = prefersReducedMotion(prefs);
  const current = overview?.tier ?? "free";
  const tiers = overview?.tiers?.length ? overview.tiers : FallbackTiers(current, t);

  useGSAP(
    () => {
      if (!membershipOpen || reduced || !cardsRef.current) return;
      const cards = cardsRef.current.querySelectorAll(".membership-card");
      gsap.fromTo(
        cards,
        { autoAlpha: 0, y: 16 },
        {
          autoAlpha: 1,
          y: 0,
          duration: 0.4,
          stagger: 0.06,
          delay: 0.06,
          ease: "power3.out",
          clearProps: "transform,opacity,visibility",
        },
      );
    },
    { dependencies: [membershipOpen], revertOnUpdate: true },
  );

  return (
    <DialogShell
      open={membershipOpen}
      onClose={closeMembership}
      className="membership-dialog"
      labelledBy="membership-title"
      initialFocusSelector="[data-autofocus]"
    >
      <div className="dialog-head">
        <div className="dialog-title-group">
          <span className="dialog-eyebrow">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 6l8 7 8-7M6.5 19h11" />
            </svg>
            VulnHunter AI
          </span>
          <h2 id="membership-title">{t("membership.title")}</h2>
          <p className="dialog-subtitle">{t("membership.subtitle")}</p>
        </div>
        <button
          type="button"
          className="dialog-close"
          onClick={closeMembership}
          aria-label={t("membership.close")}
          data-autofocus
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="M5 5l14 14M19 5 5 19" />
          </svg>
        </button>
      </div>

      <div ref={cardsRef} className="membership-grid">
        {tiers.map((tier) => {
          const isCurrent = tier.current || tier.key === current;
          const locked = tier.key !== "free";
          return (
            <SpotlightCard
              key={tier.key}
              className={`membership-card membership-card--${tier.key} ${isCurrent ? "is-current" : ""}`}
            >
              <div className="membership-card-top">
                <div>
                  <div className="membership-tier-line">
                    <span className="membership-tier-name">{t(`tier.${tier.key}`)}</span>
                    {isCurrent ? (
                      <span className="membership-badge-current">{t("tier.current")}</span>
                    ) : null}
                  </div>
                  <p className="membership-tier-desc">{t(`membership.plan_desc.${tier.key}`)}</p>
                </div>
                <span className={`membership-tier-mark membership-tier-mark--${tier.key}`} aria-hidden="true">
                  {tier.key === "free" ? "F" : tier.key === "plus" ? "P" : "P+"}
                </span>
              </div>

              <div className="membership-models">
                <span className="membership-label">{t("membership.included")}</span>
                {tier.models.length ? (
                  <ul>
                    {tier.models.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                ) : (
                  <span className="membership-models-empty">{t("membership.models_none")}</span>
                )}
              </div>

              <ul className="membership-perks">
                {PERKS.map((perk) => {
                  const ok = perk.included[tier.key];
                  return (
                    <li key={perk.key} className={ok ? "included" : "excluded"}>
                      <span className="membership-perk-icon" aria-hidden="true">
                        {ok ? <CheckMark /> : <i />}
                      </span>
                      <span>{t(perk.key)}</span>
                    </li>
                  );
                })}
              </ul>

              <div className="membership-card-foot">
                {isCurrent ? (
                  <span className="membership-state membership-state--current">{t("membership.current_plan")}</span>
                ) : !tier.open || locked ? (
                  <span className="membership-state">{t("tier.coming_soon")}</span>
                ) : (
                  <span className="membership-state">{t("tier.free")}</span>
                )}
              </div>
            </SpotlightCard>
          );
        })}
      </div>

      <div className="dialog-foot membership-foot">
        <span className="membership-note">{t("membership.not_open")}</span>
        <span className="membership-note-sub">{t("membership.no_payment")}</span>
      </div>
    </DialogShell>
  );
}
