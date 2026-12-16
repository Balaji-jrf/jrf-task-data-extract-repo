import React, { useEffect, useState } from 'react';
import './RelationshipMap.css';
import { fetchSourceDocument } from '../api';
import ResizeHandle from './ResizeHandle';

function includesName(values, name) {
  if (!name) return false;
  const normalizedName = name.toLowerCase();
  return values.some(value => String(value || '').toLowerCase().includes(normalizedName));
}

function buildEntityDetails(name, result) {
  const normalizedName = name.toLowerCase();
  const matches = values => values.some(value => String(value || '').toLowerCase().includes(normalizedName));
  const entity = (result.entities || []).find(item => item.name?.toLowerCase() === normalizedName);
  const evidence = (result.evidence || []).filter(item =>
    matches([item.statement, item.quotation])
  );
  const relationships = (result.relationships || []).filter(item =>
    [item.subject, item.object].some(value => value?.toLowerCase() === normalizedName)
  );
  const events = (result.events || []).filter(item =>
    matches([...(item.actors || []), item.location, item.description, item.quotation])
  );
  const governance = (result.governance_matrix || []).filter(item =>
    matches([item.actor, item.resource, item.arrangement])
  );
  const sources = [
    ...(entity?.pages || []).map(page => ({ page, label: 'Entity record', text: entity.description })),
    ...evidence.map(item => ({ page: item.page, label: item.evidence_id, text: item.statement || item.quotation })),
    ...relationships.map(item => ({ page: item.page, label: item.rel_id, text: item.quotation })),
    ...events.map(item => ({ page: item.page, label: item.event_id, text: item.description || item.quotation })),
    ...governance.map(item => ({ page: item.page, label: item.matrix_id, text: item.arrangement })),
  ].filter(source => Number.isFinite(Number(source.page)) && Number(source.page) > 0);

  return {
    kind: 'entity',
    name,
    entity,
    evidence,
    relationships,
    events,
    governance,
    sources,
    summary: entity?.description || relationships[0]?.quotation || events[0]?.description ||
      evidence[0]?.statement || 'No additional context was extracted for this entity.',
  };
}

function buildEventDetails(event, result) {
  const participants = [...(event.actors || []), event.location].filter(Boolean);
  const sources = Number.isFinite(Number(event.page)) && Number(event.page) > 0
    ? [{ page: event.page, label: event.event_id || 'Event', text: event.quotation || event.description }]
    : [];
  return {
    kind: 'event',
    name: event.description || 'Event',
    event,
    sources,
    summary: event.quotation || event.description || 'No event description was extracted.',
    relationships: (result.relationships || []).filter(item =>
      participants.some(name => [item.subject, item.object].some(value => value?.toLowerCase() === name.toLowerCase()))
    ).slice(0, 8),
    evidence: (result.evidence || []).filter(item =>
      participants.some(name => includesName([item.statement, item.quotation], name)) ||
      includesName([item.statement, item.quotation], event.description)
    ).slice(0, 5),
  };
}

function SourceButton({ source, onOpen }) {
  if (!source?.page) return null;
  return (
    <button
      type="button"
      className="relationship-source-link"
      onClick={() => onOpen(source)}
      aria-label={`View source page ${source.page}${source.label ? `, ${source.label}` : ''}`}
    >
      View source p. {source.page}
    </button>
  );
}

function DetailSection({ title, children }) {
  if (!children) return null;
  return (
    <section className="relationship-detail-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

function SourcePreview({ documentId, documentName, selection }) {
  const [source, setSource] = useState({ url: '', loading: false, error: '' });
  const hasSelection = Boolean(selection);

  useEffect(() => {
    if (!hasSelection) return undefined;
    if (!documentId) {
      setSource({ url: '', loading: false, error: 'Document ID is unavailable for this source.' });
      return undefined;
    }
    let active = true;
    setSource({ url: '', loading: true, error: '' });
    fetchSourceDocument(documentId)
      .then(data => {
        if (!data.s3_presigned_url) {
          throw new Error('The OCR service did not return a source document URL.');
        }
        if (active) setSource({ url: data.s3_presigned_url, loading: false, error: '' });
      })
      .catch(error => {
        if (active) setSource({ url: '', loading: false, error: error.message });
      });
    return () => { active = false; };
  }, [documentId, hasSelection]);

  if (!selection) return null;
  if (source.loading) {
    return <div className="relationship-source-status" role="status">Loading source document…</div>;
  }
  if (source.error) {
    return <div className="relationship-source-error" role="alert">{source.error}</div>;
  }
  if (!source.url) return null;

  const pageUrl = `${source.url}#page=${selection.page}`;
  const isImage = /\.(png|jpe?g|gif|webp)(?:$|[?#])/i.test(documentName || '');
  return (
    <div className="relationship-source-preview">
      <div className="relationship-source-heading">
        <strong>Source page {selection.page}</strong>
        <a href={pageUrl} target="_blank" rel="noopener noreferrer">Open original ↗</a>
      </div>
      {selection.text && <p>{selection.text}</p>}
      {isImage ? (
        <img src={source.url} alt={`${documentName || 'Source document'} page ${selection.page}`} />
      ) : (
        <iframe
          title={`${documentName || 'Source document'} page ${selection.page}`}
          src={pageUrl}
          loading="lazy"
        />
      )}
    </div>
  );
}

function RelationshipDetails({ selected, pinned, result, onOpenSource, sourceSelection }) {
  const documentUnderstanding = result.document_understanding || {};

  return (
    <aside className="relationship-details" aria-label="Selected entity or event details">
      {selected ? (
        <>
          <div className="relationship-details-heading">
            <span className="relationship-details-state">{pinned ? 'Selected · pinned' : 'Hover preview · click to pin'}</span>
            <span>{selected.kind === 'event' ? 'Timeline event' : selected.entity?.entity_type || 'Entity'}</span>
            <h4>{selected.name}</h4>
          </div>
          <p className="relationship-details-summary">{selected.summary}</p>
          {documentUnderstanding.historical_period_covered && (
            <div className="relationship-period">
              <span>Document period</span>
              <strong>{documentUnderstanding.historical_period_covered}</strong>
            </div>
          )}
          {selected.kind === 'event' && (
            <div className="relationship-fact-card">
              {selected.event.date && <strong>{selected.event.date}</strong>}
              {selected.event.actors?.length > 0 && <span>Involved: {selected.event.actors.join(', ')}</span>}
              {selected.event.location && <span>Place: {selected.event.location}</span>}
            </div>
          )}
          {selected.evidence?.length > 0 && (
            <DetailSection title="Related facts">
              {selected.evidence.slice(0, 6).map((item, index) => (
                <article className="relationship-fact-card" key={item.evidence_id || index}>
                  <p>{item.statement || item.quotation}</p>
                  {item.quotation && item.statement && <blockquote>{item.quotation}</blockquote>}
                  <SourceButton
                    source={{ page: item.page, label: item.evidence_id, text: item.statement }}
                    onOpen={onOpenSource}
                  />
                </article>
              ))}
            </DetailSection>
          )}
          {selected.relationships?.length > 0 && (
            <DetailSection title="Relationships">
              {selected.relationships.map((item, index) => (
                <article className="relationship-fact-card" key={item.rel_id || index}>
                  <strong>{item.subject} · {item.action} · {item.object}</strong>
                  {item.quotation && <blockquote>{item.quotation}</blockquote>}
                  <SourceButton
                    source={{ page: item.page, label: item.rel_id, text: item.quotation }}
                    onOpen={onOpenSource}
                  />
                </article>
              ))}
            </DetailSection>
          )}
          {selected.events?.length > 0 && (
            <DetailSection title="Related events">
              {selected.events.map((item, index) => (
                <article className="relationship-fact-card" key={item.event_id || index}>
                  <strong>{item.date || 'Undated'} · {item.description}</strong>
                  {item.actors?.length > 0 && <span>Involved: {item.actors.join(', ')}</span>}
                  {item.location && <span>Place: {item.location}</span>}
                  <SourceButton
                    source={{ page: item.page, label: item.event_id, text: item.quotation || item.description }}
                    onOpen={onOpenSource}
                  />
                </article>
              ))}
            </DetailSection>
          )}
          {selected.governance?.length > 0 && (
            <DetailSection title="Governance">
              {selected.governance.map((item, index) => (
                <article className="relationship-fact-card" key={item.matrix_id || index}>
                  <strong>{item.resource}</strong>
                  {item.actor && <span>Responsible: {item.actor}</span>}
                  {item.arrangement && <p>{item.arrangement}</p>}
                  <SourceButton
                    source={{ page: item.page, label: item.matrix_id, text: item.arrangement }}
                    onOpen={onOpenSource}
                  />
                </article>
              ))}
            </DetailSection>
          )}
          {selected.sources?.length > 0 && (
            <DetailSection title="Source references">
              <div className="relationship-source-list">
                {selected.sources.map((source, index) => (
                  <SourceButton
                    key={`${source.label}-${source.page}-${index}`}
                    source={source}
                    onOpen={onOpenSource}
                  />
                ))}
              </div>
            </DetailSection>
          )}
          <SourcePreview
            documentId={result.document_id}
            documentName={result.ocr_filename || result.doc_name}
            selection={sourceSelection}
          />
        </>
      ) : (
        <div className="relationship-details-empty">
          <strong>Explore the document</strong>
          <p>Hover a map item for a quick fact. Select an entity or event to keep its details and source references here.</p>
        </div>
      )}
    </aside>
  );
}

export default function RelationshipMap({ relationships = [], events = [], entities = [], result, search = '' }) {
  const [detailWidth, setDetailWidth] = useState(350);
  const [selectedNode, setSelectedNode] = useState(null);
  const [hoveredNode, setHoveredNode] = useState(null);
  const [sourceSelection, setSourceSelection] = useState(null);
  const maxRelationships = 18;
  const maxEvents = 8;
  const graphRelationships = relationships.slice(0, maxRelationships);
  const graphEvents = [...events]
    .sort((a, b) => (a.date || 'zzz').localeCompare(b.date || 'zzz'))
    .slice(0, maxEvents);
  const names = new Map();
  graphRelationships.forEach(relation => {
    [relation.subject, relation.object].filter(Boolean).forEach(name => {
      names.set(name.toLowerCase(), name);
    });
  });
  graphEvents.forEach(event => {
    [...(event.actors || []), event.location].filter(Boolean).forEach(name => {
      names.set(name.toLowerCase(), name);
    });
  });
  const nodes = [...names.values()].slice(0, 15);
  const positions = new Map(nodes.map((name, index) => {
    const column = index % 5;
    const row = Math.floor(index / 5);
    return [name.toLowerCase(), { x: 100 + column * 200, y: 82 + row * 102 }];
  }));
  const eventPositions = graphEvents.map((event, index) => ({
    event,
    x: 90 + ((index + 1) * 820) / (graphEvents.length + 1),
    y: 425,
  }));
  const visibleRelations = graphRelationships.filter(relation =>
    positions.has((relation.subject || '').toLowerCase()) &&
    positions.has((relation.object || '').toLowerCase())
  );
  const omittedRelationships = Math.max(0, relationships.length - visibleRelations.length);
  const omittedEvents = Math.max(0, events.length - graphEvents.length);
  const selectedDetails = selectedNode?.kind === 'entity'
    ? buildEntityDetails(selectedNode.name, result)
    : selectedNode?.kind === 'event'
      ? buildEventDetails(selectedNode.event, result)
      : null;
  const hoveredDetails = hoveredNode?.kind === 'entity'
    ? buildEntityDetails(hoveredNode.name, result)
    : hoveredNode?.kind === 'event'
      ? buildEventDetails(hoveredNode.event, result)
      : null;
  const displayedDetails = hoveredDetails || selectedDetails;
  const sameHoveredSelection = hoveredNode?.kind === selectedNode?.kind && (
    hoveredNode?.kind === 'entity'
      ? hoveredNode.name === selectedNode?.name
      : hoveredNode?.kind === 'event' &&
        (hoveredNode.event.event_id || hoveredNode.event.description) ===
        (selectedNode?.event.event_id || selectedNode?.event.description)
  );
  const displayedPinned = Boolean(selectedDetails && (!hoveredDetails || sameHoveredSelection));
  const matchingEntities = entities.filter(entity =>
    !search || [entity.name, entity.entity_type, entity.description].join(' ').toLowerCase().includes(search.toLowerCase())
  );

  function selectEntity(name) {
    setSelectedNode({ kind: 'entity', name });
  }

  function selectEvent(event) {
    setSelectedNode({ kind: 'event', event });
  }

  function openSource(source) {
    if (source?.page) setSourceSelection(source);
  }

  function handleNodeKeyDown(event, select) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select();
    }
  }

  function handleNodeBlur(event) {
    const workspace = event.currentTarget.closest('.relationship-workspace');
    if (!workspace?.contains(event.relatedTarget)) setHoveredNode(null);
  }

  if (!relationships.length && !events.length && !entities.length) return null;

  return (
    <div className="card relationship-map-card">
      <div className="card-head">
        <h3>Relationship &amp; Event Map</h3>
        <span>Source-grounded · chronological</span>
      </div>
      <div
        className="relationship-workspace"
        style={{ '--relationship-detail-width': `${detailWidth}px` }}
        onMouseLeave={() => setHoveredNode(null)}
      >
        <div className="relationship-map-main">
          {relationships.length || events.length ? (
            <div className="relationship-graph-scroll">
              <svg className="relationship-graph" viewBox="0 0 1000 540" role="group" aria-label="Interactive graph of extracted relationships and dated events">
                <defs>
                  <marker id="relationship-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="#d46a46" />
                  </marker>
                </defs>
                {visibleRelations.map((relation, index) => {
                  const from = positions.get(relation.subject.toLowerCase());
                  const to = positions.get(relation.object.toLowerCase());
                  return (
                    <g key={relation.rel_id || `relation-${index}`}>
                      <title>{`${relation.subject} ${relation.action} ${relation.object} · page ${relation.page}`}</title>
                      <line x1={from.x} y1={from.y + 24} x2={to.x} y2={to.y + 24}
                        className="relationship-edge" markerEnd="url(#relationship-arrow)" />
                      <text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 + 17}
                        className="relationship-edge-label">{relation.action}</text>
                    </g>
                  );
                })}
                {eventPositions.flatMap(({ event, x, y }, index) =>
                  [...(event.actors || []), event.location].filter(Boolean).map((name, actorIndex) => {
                    const from = positions.get(name.toLowerCase());
                    if (!from) return null;
                    return (
                      <line key={`event-link-${index}-${actorIndex}`}
                        x1={from.x} y1={from.y + 24} x2={x} y2={y - 24}
                        className="event-edge" />
                    );
                  })
                )}
                {nodes.map(name => {
                  const point = positions.get(name.toLowerCase());
                  const label = name.length > 23 ? `${name.slice(0, 21)}…` : name;
                  const isSelected = selectedNode?.kind === 'entity' && selectedNode.name === name;
                  return (
                    <g
                      key={name}
                      className={`relationship-node-group${isSelected ? ' is-selected' : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`Entity: ${name}`}
                      aria-pressed={isSelected}
                      onMouseEnter={() => setHoveredNode({ kind: 'entity', name })}
                      onFocus={() => setHoveredNode({ kind: 'entity', name })}
                      onBlur={handleNodeBlur}
                      onClick={() => selectEntity(name)}
                      onKeyDown={event => handleNodeKeyDown(event, () => selectEntity(name))}
                    >
                      <title>{name}</title>
                      <rect x={point.x - 75} y={point.y} width="150" height="48" rx="9" className="relationship-node" />
                      <text x={point.x} y={point.y + 29} textAnchor="middle" className="relationship-node-label">{label}</text>
                    </g>
                  );
                })}
                <line x1="70" y1="500" x2="930" y2="500" className="event-timeline-line" />
                {eventPositions.map(({ event, x, y }, index) => {
                  const date = event.date || 'Undated';
                  const description = event.description || '';
                  const label = description.length > 27 ? `${description.slice(0, 25)}…` : description;
                  const isSelected = selectedNode?.kind === 'event' &&
                    (selectedNode.event.event_id || selectedNode.event.description) === (event.event_id || event.description);
                  return (
                    <g
                      key={event.event_id || `event-${index}`}
                      className={`relationship-event-group${isSelected ? ' is-selected' : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`Event: ${date}: ${description}`}
                      aria-pressed={isSelected}
                      onMouseEnter={() => setHoveredNode({ kind: 'event', event })}
                      onFocus={() => setHoveredNode({ kind: 'event', event })}
                      onBlur={handleNodeBlur}
                      onClick={() => selectEvent(event)}
                      onKeyDown={keyEvent => handleNodeKeyDown(keyEvent, () => selectEvent(event))}
                    >
                      <title>{`${date}: ${description} · page ${event.page}`}</title>
                      <line x1={x} y1={y + 25} x2={x} y2="500" className="event-tick" />
                      <rect x={x - 67} y={y - 27} width="134" height="54" rx="8" className="event-node" />
                      <text x={x} y={y - 4} textAnchor="middle" className="event-node-date">{date.slice(0, 18)}</text>
                      <text x={x} y={y + 14} textAnchor="middle" className="event-node-label">{label}</text>
                      <circle cx={x} cy="500" r="5" className="event-timeline-point" />
                    </g>
                  );
                })}
              </svg>
            </div>
          ) : (
            <p className="relationship-map-empty">No relationship or event records; select an entity below to inspect its facts.</p>
          )}
          {relationships.length > 0 || events.length > 0 ? (
            <div className="relationship-graph-legend">
              <span><i className="legend-relationship" /> Supported relationship</span>
              <span><i className="legend-event" /> Actor linked to dated event</span>
              <span>Hover or select a box for its facts and sources</span>
            </div>
          ) : null}
          {(omittedRelationships > 0 || omittedEvents > 0) && (
            <div className="relationship-graph-note">
              For readability, the map shows a subset; all extracted records remain listed below.
            </div>
          )}
          {matchingEntities.length > 0 && (
            <details className="relationship-entity-directory">
              <summary>{matchingEntities.length} extracted entities</summary>
              <div>
                {matchingEntities.map(entity => (
                  <button
                    type="button"
                    key={entity.entity_id || entity.name}
                    className={selectedNode?.kind === 'entity' && selectedNode.name === entity.name ? 'active' : ''}
                    aria-pressed={selectedNode?.kind === 'entity' && selectedNode.name === entity.name}
                    onMouseEnter={() => setHoveredNode({ kind: 'entity', name: entity.name })}
                    onFocus={() => setHoveredNode({ kind: 'entity', name: entity.name })}
                    onBlur={handleNodeBlur}
                    onClick={() => selectEntity(entity.name)}
                  >
                    {entity.name}<small>{entity.entity_type}</small>
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
        <ResizeHandle
          value={detailWidth}
          min={280}
          max={560}
          onChange={setDetailWidth}
          label="Resize relationship details panel"
          reverse
          className="relationship-detail-resize"
        />
        <RelationshipDetails
          selected={displayedDetails}
          pinned={displayedPinned}
          result={result}
          onOpenSource={openSource}
          sourceSelection={sourceSelection}
        />
      </div>
    </div>
  );
}
