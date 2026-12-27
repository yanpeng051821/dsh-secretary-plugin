// Each diagram uses the same scale. A solid block identifies the root,
// lighter lines show the direction and spacing of its branches.
const logic='M13 16H19C26 16 24 7 32 7H40M19 16C26 16 24 25 32 25H40M40 7C47 7 45 3 51 3H59M40 7C47 7 45 11 51 11H59M40 25C47 25 45 21 51 21H59M40 25C47 25 45 29 51 29H59';
const bones='M13 16H54M21 16L29 4H35M21 16L29 28H35M36 16L44 4H50M36 16L44 28H50';
const diagrams={
  logicalStructure:[logic,2,13],
  logicalStructureLeft:[logic,2,13,'translate(62 0) scale(-1 1)'],
  mindMap:['M26 16C18 16 21 6 13 6H4M26 16C18 16 21 26 13 26H4M36 16C44 16 41 6 49 6H58M36 16C44 16 41 26 49 26H58',26,13],
  organizationStructure:['M31 8V21M9 21V14H53V21M3 22H15M25 22H37M47 22H59M9 22V28H4M9 28H14M53 22V28H48M53 28H58',26,2],
  catalogOrganization:['M31 8V12M12 25V12H50V25M31 12V25M12 18H20M12 25H20M31 18H39M31 25H39M50 18H58M50 25H58',26,2],
  timeline:['M12 9H58M20 9V23H27M35 9V23H42M50 9V23H57',2,6],
  timeline2:['M12 16H58M20 16V28H27M35 16V4H42M50 16V28H57',2,13],
  verticalTimeline:['M31 8V29M31 13H48M31 20H14M31 27H48',26,2],
  verticalTimeline2:['M43 8V29M43 13H17M43 20H23M43 27H17',38,2],
  verticalTimeline3:['M19 8V29M19 13H45M19 20H39M19 27H45',14,2],
  fishbone:[bones,3,13],
  fishbone2:[bones+'M52 16L60 10V22L52 16Z','M1 16Q6 6 14 9V23Q6 26 1 16Z']
};

export function layoutPreview(value){
  const spec=diagrams[value];
  if(!spec)return null;
  const [lines,x,y,transform='']=spec;
  const root=typeof x==='string'?`<path d="${x}"/>`:`<rect x="${x}" y="${y}" width="10" height="6" rx="2"/>`;
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 62 32');
  svg.setAttribute('aria-hidden','true');
  svg.innerHTML=`<g transform="${transform}" fill="currentColor"><path d="${lines}" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" opacity=".72"/>${root}</g>`;
  return svg;
}

export const layoutStyles=`
.sm-studio .s-layouts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:4px}
.sm-studio .s-layouts button{position:relative;flex-direction:column;gap:5px;padding:7px 2px;min-height:66px;height:auto;white-space:normal;font-size:12px;line-height:1.3}
.sm-studio .s-layouts svg{width:58px;height:30px;color:var(--secondary)}
.sm-studio .s-layouts button[aria-pressed=true]{background:color-mix(in srgb,var(--accent) 9%,transparent);font-weight:600}
.sm-studio .s-layouts button[aria-pressed=true]::after{content:"";position:absolute;right:7px;top:7px;width:4px;height:8px;border:solid var(--accent);border-width:0 1.6px 1.6px 0;transform:rotate(45deg)}
.sm-studio .s-layouts button:is(:hover,:focus-visible,[aria-pressed=true]) svg{color:var(--accent)}
@media(max-width:340px){.sm-studio .s-layouts{grid-template-columns:repeat(2,minmax(0,1fr))}}
`;
