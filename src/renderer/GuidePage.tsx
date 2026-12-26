import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge } from "./bridge-client";
import { GUIDE_SECTIONS, preferredVariantId, type GearPiece, type GearSet, type GuideDiff, type GuideDocument, type GuideNode, type GuideVariant, type TextBlock } from "../core/guides";
import type { SavedGuide } from "../core/types";
import { AtlasTree } from "./AtlasTree";
import { PassiveTree } from "./PassiveTree";

const api = bridge();

function Blocks({ blocks }: { blocks: TextBlock[] }) {
  if (!blocks.length) return null;
  return (
    <div className="guide-copy">
      {blocks.map((block, index) =>
        block.kind === "h" ? (
          <h3 key={index}>{block.href ? <a href={block.href} target="_blank" rel="noreferrer">{block.text}</a> : block.text}</h3>
        ) : block.kind === "li" ? (
          <p key={index} className="guide-point">{block.text}</p>
        ) : (
          <p key={index}>{block.href ? <a href={block.href} target="_blank" rel="noreferrer">{block.text}</a> : block.text}</p>
        ),
      )}
    </div>
  );
}

function placeCard(x: number, y: number, width: number): { left: number; top: number } {
  const left = Math.max(8, Math.min(x + 16, window.innerWidth - width - 8));
  const top = y > window.innerHeight - 240 ? Math.max(8, y - 240) : Math.min(y + 16, window.innerHeight - 48);
  return { left, top };
}

function GearHover({ piece, x, y }: { piece: GearPiece; x: number; y: number }) {
  const width = 320;
  const { left, top } = placeCard(x, y, width);
  return (
    <aside className="hover-card" style={{ left, top, width }}>
      <p className={piece.unique ? "rarity-unique" : ""}>{piece.unique ? "Unique" : piece.slot}</p>
      <h2>{piece.name}</h2>
      <p className="muted">{piece.slot}</p>
      {piece.mods.length > 0 && <ul>{piece.mods.map((mod) => <li key={mod}>{mod}</li>)}</ul>}
      {piece.stats.length > 0 && <p className="muted">{piece.stats.join(" · ")}</p>}
      {piece.runes.length > 0 && <p className="muted">Runes: {piece.runes.join(", ")}</p>}
      {piece.anointment && <p className="muted">Anoint: {piece.anointment}</p>}
    </aside>
  );
}

function NodeHover({ node, x, y }: { node: GuideNode; x: number; y: number }) {
  const width = 320;
  const { left, top } = placeCard(x, y, width);
  const lines = node.lines ?? [];
  return (
    <aside className="hover-card" style={{ left, top, width }}>
      <p>{node.kind}</p>
      <h2>{node.name}</h2>
      {lines.length > 0 && <ul>{lines.map((line) => <li key={line}>{line}</li>)}</ul>}
    </aside>
  );
}

function Slot({
  piece,
  priority,
  className,
  label,
  onHover,
}: {
  piece: GearPiece | undefined;
  priority: number;
  className: string;
  label: string;
  onHover: (piece: GearPiece | null, x?: number, y?: number) => void;
}) {
  return (
    <div
      className={`slot ${className}${piece?.unique ? " unique" : ""}${piece ? "" : " empty"}`}
      onMouseEnter={(event) => piece && onHover(piece, event.clientX, event.clientY)}
      onMouseMove={(event) => piece && onHover(piece, event.clientX, event.clientY)}
      onMouseLeave={() => onHover(null)}
    >
      {priority > 0 && <b>{priority}</b>}
      {piece?.icon ? <img src={piece.icon} alt="" /> : <span>{label}</span>}
    </div>
  );
}

function take(gear: GearPiece[], slot: string, index: number): GearPiece | undefined {
  return gear.filter((piece) => piece.slot === slot)[index];
}

function priorityOf(names: string[], piece: GearPiece | undefined): number {
  if (!piece) return 0;
  const index = names.indexOf(piece.name);
  return index < 0 ? 0 : index + 1;
}

function VariantView({
  variant,
  className,
  ascendancyName,
  onHover,
  onNode,
}: {
  variant: GuideVariant;
  className: string;
  ascendancyName: string;
  onHover: (piece: GearPiece | null, x?: number, y?: number) => void;
  onNode: (node: GuideNode | null, x?: number, y?: number) => void;
}) {
  const sets = [...new Set(variant.gear.map((piece) => piece.set).filter((set): set is GearSet => set != null))];
  const [set, setSet] = useState<GearSet>(sets[0] ?? "set1");
  const gear = variant.gear.filter((piece) => piece.set == null || piece.set === set);
  const mainTree = variant.trees.find((entry) => entry.label === "Main");
  const ascendancy = variant.trees.find((entry) => entry.label === "Ascendancy");
  const weaponSets = variant.trees.filter((entry) => entry.label.startsWith("Weapon set") && (entry.tree.ids?.length ?? 0) > 0);
  const [weaponSet, setWeaponSet] = useState(weaponSets[0]?.label ?? "");
  const [focus, setFocus] = useState<{ name: string; at: number } | null>(null);
  const chosenWeapon = weaponSets.find((entry) => entry.label === weaponSet) ?? weaponSets[0];
  const allocated = [
    ...(mainTree?.tree.ids ?? []),
    ...(ascendancy?.tree.ids ?? []),
    ...(chosenWeapon?.tree.ids ?? []),
  ];
  const slot = (className: string, label: string, piece: GearPiece | undefined) => (
    <Slot className={className} label={label} piece={piece} priority={priorityOf(variant.gearPriority, piece)} onHover={onHover} />
  );
  return (
    <>
      <section id="guide-equipment">
        <h2>Equipment</h2>
        {sets.length > 1 && (
          <div className="variant-bar">
            {sets.map((entry) => (
              <button key={entry} type="button" className={entry === set ? "on" : ""} onClick={() => setSet(entry)}>
                {entry === "set1" ? "Set 1" : entry === "set2" ? "Set 2" : "Set 3"}
              </button>
            ))}
          </div>
        )}
        <div className="doll" onMouseLeave={() => onHover(null)}>
          {slot("at-weapon", "Weapon", take(gear, "Weapon", 0))}
          {slot("at-helmet", "Helmet", take(gear, "Helmet", 0))}
          {take(gear, "Off hand", 0) && slot("at-offhand", "Off hand", take(gear, "Off hand", 0))}
          {slot("at-amulet", "Amulet", take(gear, "Amulet", 0))}
          {slot("at-ring-l", "Ring", take(gear, "Ring", 0))}
          {slot("at-body", "Body", take(gear, "Body armour", 0))}
          {slot("at-ring-r", "Ring", take(gear, "Ring", 1))}
          {slot("at-gloves", "Gloves", take(gear, "Gloves", 0))}
          {slot("at-belt", "Belt", take(gear, "Belt", 0))}
          {slot("at-boots", "Boots", take(gear, "Boots", 0))}
          {slot("at-flask-l", "Flask", take(gear, "Flask", 0))}
          {slot("at-charm-1", "Charm", take(gear, "Charm", 0))}
          {slot("at-charm-2", "Charm", take(gear, "Charm", 1))}
          {slot("at-charm-3", "Charm", take(gear, "Charm", 2))}
          {slot("at-flask-r", "Flask", take(gear, "Flask", 1))}
        </div>
        <Blocks blocks={variant.gearNotes} />
      </section>
      <section id="guide-gems">
        <h2>Skill Gems</h2>
        {variant.requirements && (
          <p className="muted">Supports need Str {variant.requirements.str} · Dex {variant.requirements.dex} · Int {variant.requirements.int}</p>
        )}
        <div className="gem-list">
          {variant.skills.map((skill, index) => (
            <article key={`${skill.name}-${index}`} className="gem-row">
              <div className="gem-name">
                {skill.icon && <img src={skill.icon} alt="" />}
                <strong>{index + 1}. {skill.name}</strong>
              </div>
              <div className="gem-supports">
                {skill.supports.map((support) => (
                  <span key={support.name}>
                    {support.icon && <img src={support.icon} alt="" />}
                    {support.name}
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
        <Blocks blocks={variant.skillNotes} />
      </section>
      <section id="guide-tree">
        <h2>Passive Tree</h2>
        {weaponSets.length > 1 && (
          <div className="variant-bar tree-sets">
            {weaponSets.map((entry) => (
              <button key={entry.label} type="button" className={entry.label === chosenWeapon?.label ? "on" : ""} onClick={() => setWeaponSet(entry.label)}>
                {entry.label}
              </button>
            ))}
          </div>
        )}
        <PassiveTree className={className} ascendancy={ascendancyName} allocated={allocated} focusName={focus?.name ?? null} focusAt={focus?.at ?? 0} />
        {mainTree && mainTree.tree.nodes.length > 0 && (
          <div className="node-strip" onMouseLeave={() => onNode(null)}>
            <p className="muted">Notable priority</p>
            {mainTree.tree.nodes.map((node, index) => (
              <span
                key={node.name}
                onMouseEnter={(event) => onNode(node, event.clientX, event.clientY)}
                onMouseMove={(event) => onNode(node, event.clientX, event.clientY)}
                onClick={() => setFocus({ name: node.name, at: Date.now() })}
              >
                <b>{index + 1}</b>
                {node.icon && <img src={node.icon} alt="" />}
              </span>
            ))}
          </div>
        )}
        {ascendancy && ascendancy.tree.nodes.length > 0 && (
          <div className="node-strip" onMouseLeave={() => onNode(null)}>
            <p className="muted">Ascendancy priority</p>
            {ascendancy.tree.nodes.map((node, index) => (
              <span
                key={node.name}
                onMouseEnter={(event) => onNode(node, event.clientX, event.clientY)}
                onMouseMove={(event) => onNode(node, event.clientX, event.clientY)}
                onClick={() => setFocus({ name: node.name, at: Date.now() })}
              >
                <b>{index + 1}</b>
                {node.icon && <img src={node.icon} alt="" />}
              </span>
            ))}
          </div>
        )}
        <Blocks blocks={variant.treeNotes} />
      </section>
      {variant.atlas && (
        <section id="guide-atlas">
          <h2>Atlas Tree</h2>
          <AtlasTree allocated={variant.atlas.trees.flatMap((tree) => tree.ids)} choices={variant.atlas.choices ?? []} />
          {variant.atlas.trees.map((tree) => (
            <p key={tree.label}><strong>{tree.label}.</strong> {tree.ids.length} allocated</p>
          ))}
          <Blocks blocks={variant.atlasNotes ?? []} />
        </section>
      )}
    </>
  );
}

export function GuidePage({ guide, onTitle }: { guide: SavedGuide; onTitle: (title: string) => void }) {
  const [document, setDocument] = useState<GuideDocument | null>(null);
  const [message, setMessage] = useState("Opening the saved guide…");
  const [variantId, setVariantId] = useState<string | null>(preferredVariantId(guide.url));
  const [gearHover, setGearHover] = useState<{ piece: GearPiece; x: number; y: number } | null>(null);
  const [nodeHover, setNodeHover] = useState<{ node: GuideNode; x: number; y: number } | null>(null);
  const [buildNote, setBuildNote] = useState("");
  const [savingBuild, setSavingBuild] = useState(false);
  const [diff, setDiff] = useState<GuideDiff | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const keepSection = useRef<string | null>(null);
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;

  function sectionAtTop(): string | null {
    const scroller = scrollerRef.current;
    if (!scroller) return null;
    const edge = scroller.getBoundingClientRect().top + 24;
    const sections = Array.from(scroller.querySelectorAll<HTMLElement>("section[id^='guide-']"));
    let current: HTMLElement | null = null;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= edge) current = section;
      else break;
    }
    return current?.id ?? "";
  }

  function chooseVariant(id: string) {
    keepSection.current = sectionAtTop();
    setVariantId(id);
  }

  useEffect(() => {
    let gone = false;
    setDocument(null);
    setMessage("Opening the saved guide…");
    setVariantId(preferredVariantId(guide.url));
    setGearHover(null);
    setDiff(null);
    void api.readGuide(guide.id).then((saved) => {
      if (gone) return;
      if (saved) {
        setDocument(saved);
        setMessage("");
        onTitleRef.current(saved.title);
        void api.readGuideDiff(guide.id).then((next) => {
          if (!gone) setDiff(next);
        });
        return;
      }
      setMessage("Saving a local copy…");
      return api.fetchGuide(guide.id, guide.url).then((fresh) => {
        if (gone) return;
        setDocument(fresh);
        setMessage("");
        onTitleRef.current(fresh.title);
      });
    }).catch((error: unknown) => {
      if (!gone) setMessage(error instanceof Error ? error.message : "The guide could not be saved.");
    });
    return () => {
      gone = true;
    };
  }, [guide.id, guide.url]);

  const variant = document?.variants.find((entry) => entry.id === variantId) ?? document?.variants[0] ?? null;
  useLayoutEffect(() => {
    const id = keepSection.current;
    const scroller = scrollerRef.current;
    if (id == null || !scroller) return;
    if (!id) {
      scroller.scrollTop = 0;
      return;
    }
    const target = window.document.getElementById(id);
    if (!target) return;
    scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, [variant?.id]);
  useEffect(() => {
    setGearHover(null);
    setNodeHover(null);
  }, [variant?.id]);
  const quests = document?.quests ?? [];
  const acts = [...new Set(quests.map((quest) => quest.act))];

  function jump(id: string) {
    window.document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function saveBuild() {
    if (!variant) return;
    setSavingBuild(true);
    setBuildNote("Saving this variant into the game…");
    try {
      const saved = await api.saveGuideBuild(guide.id, variant.id);
      setBuildNote(`Saved "${saved.name}" into the game's build folder.`);
    } catch (error) {
      setBuildNote(error instanceof Error ? error.message : "The build could not be saved.");
    } finally {
      setSavingBuild(false);
    }
  }

  async function refresh() {
    setMessage("Replacing the saved copy…");
    try {
      const fresh = await api.fetchGuide(guide.id, guide.url);
      setDocument(fresh);
      setDiff(fresh.diff ?? await api.readGuideDiff(guide.id));
      onTitle(fresh.title);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The guide could not be refreshed.");
    }
  }

  return (
    <div className="guide">
      {document && document.variants.length > 0 && (
        <div className="variant-bar guide-variants">
          {document.variants.map((entry) => (
            <button key={entry.id} type="button" className={variant?.id === entry.id ? "on" : ""} onClick={() => chooseVariant(entry.id)}>
              {entry.title}
            </button>
          ))}
        </div>
      )}
      <div className="guide-body">
      <aside className="guide-toc">
        <button type="button" className="primary" onClick={() => void refresh()} disabled={message.startsWith("Replacing") || message.startsWith("Saving")}>Refresh</button>
        <button type="button" onClick={() => void saveBuild()} disabled={!variant || savingBuild}>Save to game</button>
        <p className="muted">Saved on this machine. Refresh replaces that copy. Save to game puts the variant you are looking at in Path of Exile 2.</p>
        {buildNote && <p className="muted">{buildNote}</p>}
        {GUIDE_SECTIONS.filter((name) => name !== "Atlas Tree" || document?.variants.some((entry) => entry.atlas)).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => jump(name === "Build Overview" ? "guide-overview" : name === "Strengths and Weaknesses" ? "guide-strengths" : name === "Equipment" ? "guide-equipment" : name === "Skill Gems" ? "guide-gems" : name === "Passive Tree" ? "guide-tree" : name === "Atlas Tree" ? "guide-atlas" : name === "Diff" ? "guide-diff" : "guide-quests")}
          >
            {name}
          </button>
        ))}
      </aside>
      <div className="guide-scroll" ref={scrollerRef}>
        {message && <p className="guide-status">{message}</p>}
        {document && (
          <article className="guide-doc">
            <header className="guide-heading">
              <p className="mark">{[document.className, document.ascendancy].filter(Boolean).join(" · ")}</p>
              <h1>{document.title}</h1>
              <p className="muted">{document.author}{document.updatedAt ? ` · updated ${document.updatedAt.slice(0, 10)}` : ""}</p>
            </header>
            <section id="guide-overview">
              <h2>Build Overview</h2>
              <Blocks blocks={document.overview} />
            </section>
            <section id="guide-strengths">
              <h2>Strengths and Weaknesses</h2>
              <div className="strength-grid">
                <div>
                  <h3>Strengths</h3>
                  {document.strengths.map((point) => <p key={point} className="guide-point">{point}</p>)}
                </div>
                <div>
                  <h3>Weaknesses</h3>
                  {document.weaknesses.map((point) => <p key={point} className="guide-point">{point}</p>)}
                </div>
              </div>
            </section>
            {variant && (
              <VariantView
                key={variant.id}
                variant={variant}
                className={document.className}
                ascendancyName={document.ascendancy}
                onHover={(piece, x = 0, y = 0) => setGearHover(piece ? { piece, x, y } : null)}
                onNode={(node, x = 0, y = 0) => setNodeHover(node ? { node, x, y } : null)}
              />
            )}
            <section id="guide-quests">
              <h2>Quest Rewards</h2>
              {acts.map((act) => (
                <div key={act} className="quest-act">
                  <h3>{act}</h3>
                  {quests.filter((quest) => quest.act === act).map((quest) => (
                    <p key={`${quest.area}-${quest.name}`}><strong>{quest.area ? `${quest.area} — ` : ""}{quest.name}.</strong> {quest.reward}</p>
                  ))}
                </div>
              ))}
            </section>
            <section id="guide-diff">
              <h2>Diff</h2>
              {!diff && <p className="muted">Refresh the guide to compare it with the copy saved before.</p>}
              {diff && diff.lines.length === 0 && <p className="muted">Nothing changed from the previous saved copy.</p>}
              {diff && diff.lines.length > 0 && (
                <div className="guide-diff">
                  <p className="muted">Compared with the copy saved {diff.previousFetchedAt.slice(0, 10)}.</p>
                  {diff.lines.map((line) => (
                    <article key={`${line.kind}-${line.path}`} className={`guide-diff-line ${line.kind}`}>
                      <strong>{line.path}</strong>
                      {line.before && <pre>{line.before}</pre>}
                      {line.after && <pre>{line.after}</pre>}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </article>
        )}
      </div>
      </div>
      {gearHover && <GearHover piece={gearHover.piece} x={gearHover.x} y={gearHover.y} />}
      {nodeHover && <NodeHover node={nodeHover.node} x={nodeHover.x} y={nodeHover.y} />}
    </div>
  );
}
