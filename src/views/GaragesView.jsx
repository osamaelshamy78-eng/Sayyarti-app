import { useState, useEffect } from "react";
import { Info, MapPin, ChevronRight, ChevronLeft, Navigation, Wrench, FileText, X } from "lucide-react";
import { supabase } from "../supabaseClient";
import GarageNetworkCta from "../components/GarageNetworkCta";
import { issueFilterFromUrl, garageMatchesIssue, IssueGarageBanner } from "../components/IssueGarages";
import { GARAGES } from "../data/directory";
import { useCloseOnBack } from "../backButton";
import { C } from "../theme";

const SPECIALTY_LABELS = {
  engine: { ar: "متخصص في المحركات", en: "Engine specialist" },
  electrical: { ar: "متخصص في كهرباء السيارات", en: "Auto electrical specialist" },
  ac: { ar: "متخصص في التكييف والتبريد", en: "AC & cooling specialist" },
  brakes: { ar: "متخصص في الفرامل", en: "Brakes specialist" },
  general: { ar: "صيانة عامة", en: "General repair" },
};

function haversineKm(lat1, lng1, lat2, lng2) {
  if ([lat1, lng1, lat2, lng2].some((v) => v == null)) return null;
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// The text for the app's language, falling back to the other language, then to what the owner typed.
function pick(lang, ar, en, original) {
  return (lang === "ar" ? ar || en : en || ar) || original || "";
}

export function GaragesView({ lang, t, country, setCountry, isRTL }) {
  const [dbGarages, setDbGarages] = useState([]);
  const [userLoc, setUserLoc] = useState(null);
  const [selected, setSelected] = useState(null);
  const [specialty] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get("specialty") || null;
    } catch {
      return null;
    }
  });
  const [issueKey] = useState(issueFilterFromUrl);
  const data = GARAGES[country];
  useEffect(() => {
    let active = true;
    if (supabase) {
      supabase.from("garage_directory").select("*").eq("country", country).order("rank", { ascending: true }).order("created_at", { ascending: false })
        .then(({ data }) => { if (active) setDbGarages(data || []); });
    }
    return () => { active = false; };
  }, [country]);
  useEffect(() => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => setUserLoc({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => {},
      { timeout: 6000, maximumAge: 300000 }
    );
  }, []);

  const combinedGarages = [
    ...data.list.map((g, i) => ({
      key: `static-${i}`,
      name: lang === "ar" ? g.nameAr || g.name : g.name,
      area: g.area[lang],
      note: g.note[lang],
      searchText: [g.name, g.area.en, g.note.en].join(" "),
      specialty: g.specialty || "general",
      lat: g.lat,
      lng: g.lng,
      photos: [],
      mapLink: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${g.name} ${g.area.en} ${data.en}`)}`,
    })),
    ...dbGarages.map((g) => {
      const photos = (Array.isArray(g.photo_urls) && g.photo_urls.length ? g.photo_urls : [g.photo_url]).filter(Boolean);
      return {
        key: g.id,
        name: pick(lang, g.garage_name_ar, g.garage_name_en, g.garage_name),
        area: pick(lang, g.address_ar, g.address_en, g.address),
        note: pick(lang, g.description_ar, g.description_en, g.description),
        searchText: [g.garage_name, g.garage_name_en, g.address_en, g.description_en, g.description].filter(Boolean).join(" "),
        specialty: g.specialty || "general",
        lat: g.lat,
        lng: g.lng,
        photos,
        mapLink: g.map_link
          || (g.lat != null && g.lng != null ? `https://www.google.com/maps?q=${g.lat},${g.lng}` : null)
          || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((g.garage_name_en || g.garage_name) + " " + (g.address_en || g.address))}`,
      };
    }),
  ].map((g) => ({
    ...g,
    distanceKm: userLoc ? haversineKm(userLoc.lat, userLoc.lng, g.lat, g.lng) : null,
  }));

  combinedGarages.sort((a, b) => {
    if (specialty) {
      const aMatch = a.specialty === specialty ? 0 : 1;
      const bMatch = b.specialty === specialty ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
    }
    if (a.distanceKm != null && b.distanceKm != null) return a.distanceKm - b.distanceKm;
    if (a.distanceKm != null) return -1;
    if (b.distanceKm != null) return 1;
    return 0;
  });

  // opened from an issue page: only garages whose text mentions that kind of work,
  // or all of them when none does (rather than an empty list)
  const issueMatches = issueKey
    ? combinedGarages.filter((g) => garageMatchesIssue([g.searchText, g.name, g.area, g.note].join(" "), issueKey))
    : [];
  const noIssueMatch = !!issueKey && issueMatches.length === 0;
  const shownGarages = issueKey && !noIssueMatch ? issueMatches : combinedGarages;
  const kmLabel = lang === "ar" ? "كم" : "km";

  return (
    <div className="px-5 pt-5 pb-6">
      <GarageNetworkCta lang={lang} />
      <h1 style={{ color: C.text, fontSize: 21, fontWeight: 700, margin: 0 }}>
        {t.garagesHeading}
      </h1>
      <p style={{ color: C.textDim, fontSize: 13, marginTop: 4, marginBottom: 14 }}>{t.garagesSub}</p>

      <div className="flex gap-2 mb-4">
        {Object.keys(GARAGES).map((code) => {
          const active = code === country;
          return (
            <button
              key={code}
              onClick={() => setCountry(code)}
              style={{
                flex: 1,
                border: `1px solid ${active ? C.accent : C.line}`,
                background: active ? `${C.accent}18` : C.surface,
                color: active ? C.accent : C.textDim,
                borderRadius: 10,
                padding: "9px 6px",
                fontSize: 11.5,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {GARAGES[code][lang]}
            </button>
          );
        })}
      </div>

      <div
        className="flex items-start gap-2 mb-4"
        style={{
          background: `${C.blue}14`,
          border: `1px solid ${C.blue}44`,
          borderRadius: 10,
          padding: "10px 12px",
        }}
      >
        <Info size={14} color={C.blue} style={{ marginTop: 2, flexShrink: 0 }} />
        <span style={{ color: C.textDim, fontSize: 11.5, lineHeight: 1.5 }}>{t.garagesNote}</span>
      </div>

      <div className="flex flex-col gap-2.5">
        {issueKey && <IssueGarageBanner lang={lang} issueKey={issueKey} noMatch={noIssueMatch} />}
        {shownGarages.map((g) => {
          const Chevron = isRTL ? ChevronLeft : ChevronRight;
          return (
            <button
              key={g.key}
              onClick={() => setSelected(g)}
              className="w-full"
              style={{
                background: C.surface,
                border: `1px solid ${C.line}`,
                borderRadius: 14,
                overflow: "hidden",
                padding: 0,
                cursor: "pointer",
                textAlign: isRTL ? "right" : "left",
                display: "block",
              }}
            >
              {g.photos[0] && (
                <div style={{ position: "relative" }}>
                  <img src={g.photos[0]} alt={g.name} style={{ width: "100%", height: 130, objectFit: "cover", display: "block" }} onError={(e) => (e.currentTarget.style.display = "none")} />
                  {g.photos.length > 1 && (
                    <span style={{ position: "absolute", bottom: 8, [isRTL ? "left" : "right"]: 8, background: "rgba(14,27,44,.72)", color: "#fff", fontSize: 11, fontWeight: 700, borderRadius: 999, padding: "3px 9px" }}>
                      {lang === "ar" ? `${g.photos.length} صور` : `${g.photos.length} photos`}
                    </span>
                  )}
                </div>
              )}
              <div style={{ padding: "14px 16px" }}>
                <div className="flex items-start justify-between gap-2">
                  <span style={{ color: C.text, fontSize: 14, fontWeight: 700 }}>{g.name}</span>
                  <Chevron size={17} color={C.accent} style={{ flexShrink: 0, marginTop: 1 }} />
                </div>
                <div style={{ color: C.accentDim, fontSize: 11.5, marginTop: 3, fontWeight: 600 }}>
                  {g.area}
                  {g.distanceKm != null && ` · ${g.distanceKm.toFixed(1)} ${kmLabel}`}
                </div>
                <div style={{ color: C.textDim, fontSize: 11.5, marginTop: 5 }}>
                  {SPECIALTY_LABELS[g.specialty]?.[lang] || SPECIALTY_LABELS.general[lang]}
                </div>
                <div style={{ color: C.blue, fontSize: 11, marginTop: 7, fontWeight: 600 }}>
                  {lang === "ar" ? "عرض التفاصيل" : "View details"}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {selected && (
        <GarageDetails garage={selected} lang={lang} isRTL={isRTL} kmLabel={kmLabel} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}

function GarageDetails({ garage: g, lang, isRTL, kmLabel, onClose }) {
  useCloseOnBack(true, onClose);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [zoomed, setZoomed] = useState(null);
  const ar = lang === "ar";
  const Back = isRTL ? ChevronRight : ChevronLeft;
  const sectionTitle = { color: C.text, fontSize: 13.5, fontWeight: 700, margin: "0 0 6px" };
  const box = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: 14, padding: "14px 16px", marginBottom: 12 };

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  return (
    <div dir={isRTL ? "rtl" : "ltr"} style={{ position: "fixed", inset: 0, zIndex: 10000, background: C.bg, overflowY: "auto", WebkitOverflowScrolling: "touch" }}>
      <div style={{ position: "sticky", top: 0, zIndex: 2, background: C.surface, borderBottom: `1px solid ${C.line}`, display: "flex", alignItems: "center", gap: 8, padding: "12px 14px" }}>
        <button onClick={onClose} aria-label={ar ? "رجوع" : "Back"} style={{ border: "none", background: "none", padding: 4, cursor: "pointer", display: "flex" }}>
          <Back size={22} color={C.accent} />
        </button>
        <span style={{ color: C.text, fontWeight: 700, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.name}</span>
      </div>

      {g.photos.length > 0 && (
        <div style={{ position: "relative", background: "#0E1B2C" }}>
          <div
            dir="ltr"
            onScroll={(e) => {
              const el = e.currentTarget;
              setPhotoIndex(Math.round(el.scrollLeft / el.clientWidth));
            }}
            style={{ display: "flex", overflowX: "auto", scrollSnapType: "x mandatory", scrollbarWidth: "none" }}
          >
            {g.photos.map((src, i) => (
              <img
                key={src}
                src={src}
                alt={`${g.name} ${i + 1}`}
                onClick={() => setZoomed(src)}
                style={{ flex: "0 0 100%", width: "100%", height: 240, objectFit: "cover", scrollSnapAlign: "center", display: "block", cursor: "zoom-in" }}
              />
            ))}
          </div>
          {g.photos.length > 1 && (
            <div style={{ position: "absolute", bottom: 10, left: 0, right: 0, display: "flex", justifyContent: "center", gap: 6 }}>
              {g.photos.map((_, i) => (
                <span key={i} style={{ width: i === photoIndex ? 18 : 7, height: 7, borderRadius: 999, background: i === photoIndex ? "#fff" : "rgba(255,255,255,.55)", transition: "width .2s" }} />
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ padding: "16px 16px 110px" }}>
        <h2 style={{ color: C.text, fontSize: 20, fontWeight: 700, margin: "0 0 6px" }}>{g.name}</h2>
        <div className="flex flex-wrap items-center gap-2" style={{ marginBottom: 14 }}>
          <span style={{ background: `${C.accent}14`, color: C.accent, border: `1px solid ${C.accent}44`, borderRadius: 999, padding: "4px 10px", fontSize: 11.5, fontWeight: 700 }}>
            {SPECIALTY_LABELS[g.specialty]?.[lang] || SPECIALTY_LABELS.general[lang]}
          </span>
          {g.distanceKm != null && (
            <span style={{ color: C.textDim, fontSize: 12 }}>
              {ar ? `يبعد عنك ${g.distanceKm.toFixed(1)} ${kmLabel}` : `${g.distanceKm.toFixed(1)} ${kmLabel} away`}
            </span>
          )}
        </div>

        <div style={box}>
          <div className="flex items-center gap-2" style={sectionTitle}>
            <Wrench size={15} color={C.accent} />
            <span>{ar ? "التخصص والخدمات" : "Specialty & services"}</span>
          </div>
          <p style={{ color: C.textDim, fontSize: 13, lineHeight: 1.75, margin: 0, whiteSpace: "pre-line" }}>
            {g.note || (ar ? "لم يُضف صاحب الجراج وصفًا للخدمات بعد." : "The garage owner hasn't added a description of services yet.")}
          </p>
        </div>

        <div style={box}>
          <div className="flex items-center gap-2" style={sectionTitle}>
            <MapPin size={15} color={C.accent} />
            <span>{ar ? "العنوان" : "Address"}</span>
          </div>
          <p style={{ color: C.textDim, fontSize: 13, lineHeight: 1.75, margin: 0 }}>{g.area}</p>
        </div>

        <div className="flex items-start gap-2" style={{ color: C.textDim, fontSize: 11, lineHeight: 1.6 }}>
          <FileText size={13} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{ar ? "المعلومات مقدَّمة من صاحب الجراج. ننصح بالتواصل مع الجراج قبل الزيارة." : "Details are provided by the garage owner. We recommend contacting the garage before visiting."}</span>
        </div>
      </div>

      <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 10001, background: C.surface, borderTop: `1px solid ${C.line}`, padding: "12px 16px calc(12px + env(safe-area-inset-bottom))" }}>
        <button
          onClick={() => window.open(g.mapLink, "_blank", "noopener,noreferrer")}
          style={{ width: "100%", border: "none", borderRadius: 12, background: C.accent, color: C.onAccent, fontWeight: 800, fontSize: 15, padding: "13px 16px", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}
        >
          <Navigation size={17} />
          {ar ? "افتح الموقع في الخرائط" : "Open in Maps"}
        </button>
      </div>

      {zoomed && (
        <div onClick={() => setZoomed(null)} style={{ position: "fixed", inset: 0, zIndex: 10002, background: "rgba(0,0,0,.92)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <button aria-label={ar ? "إغلاق" : "Close"} style={{ position: "absolute", top: 14, [isRTL ? "left" : "right"]: 14, border: "none", background: "rgba(255,255,255,.15)", borderRadius: 999, padding: 8, display: "flex" }}>
            <X size={20} color="#fff" />
          </button>
          <img src={zoomed} alt="" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
        </div>
      )}
    </div>
  );
}
