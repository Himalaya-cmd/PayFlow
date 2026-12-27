// A layered river valley. Fixed geometry keeps the scenery stable across renders.
const layers = [
  {
    y: 448,
    points: [0, 45, 14, 40, 82, 66, 100, 124, 89, 90, 37, 0, 44, 14, 24],
    color: '#a5d8c3',
  },
  {
    y: 507,
    points: [5, 25, 45, 40, 82, 90, 118, 104, 130, 123, 88, 65, 55, 32, 0],
    color: '#62b9ac',
  },
  {
    y: 561,
    points: [0, 19, 44, 52, 80, 96, 100, 140, 122, 106, 113, 82, 35, 12, 7],
    color: '#288f87',
  },
  {
    y: 605,
    points: [2, 48, 76, 63, 100, 103, 129, 147, 112, 80, 56, 45, 11, 0, 12],
    color: '#086865',
  },
];
function ridge(y: number, points: number[], index: number) {
  const delta = 800 / (points.length - 1);
  return points.slice(0, -1).flatMap((h, i) =>
    Array.from({ length: 20 }, (_, j) => {
      const x = (i + j / 20) * delta;
      const rise = Math.sin(x * 4 + index) * 2 + Math.cos(x / 7) * 3 + Math.sin(x / 29) * 5;
      return [x, y + h + ((points[i + 1] - h) * j) / 20 + rise];
    })
  );
}
export function Landscape() {
  return (
    <svg
      className="scenery"
      aria-hidden="true"
      viewBox="0 0 800 1000"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2=".2" y2=".65">
          <stop stopColor="#21a7a4" />
          <stop offset=".46" stopColor="#9ae4d1" />
          <stop offset=".8" stopColor="#ffefbb" />
          <stop offset="1" stopColor="#ffbc7d" />
        </linearGradient>
        <linearGradient id="light" x2=".25" y2="1">
          <stop stopColor="#fff" />
          <stop offset="1" stopColor="#bcfff0" />
        </linearGradient>
        <linearGradient id="shadow" x1=".1" y1=".8" x2=".94" y2=".3">
          <stop stopColor="#0c857c" />
          <stop offset="1" stopColor="#004942" />
        </linearGradient>
        <linearGradient id="river" x2="0" y2="1">
          <stop stopColor="#fff4ad" />
          <stop offset=".42" stopColor="#61d9bc" />
          <stop offset="1" stopColor="#148f8c" />
        </linearGradient>
        <linearGradient id="base" x2="0" y2="1">
          <stop stopColor="#033e40" stopOpacity="0" />
          <stop offset="1" stopColor="#022f33" />
        </linearGradient>
        <radialGradient id="sun">
          <stop stopColor="#fffbd2" />
          <stop offset="1" stopColor="#ffe09b" stopOpacity="0" />
        </radialGradient>
        <filter id="paper">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".68"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <path
          id="pine"
          d="M0 0l-10 2 5-7 -4 1 5-8 -3 1 5-8 -2 1 4-14 4 14 -2-1 5 8 -3-1 5 8 -4-1 5 7Z"
        />
        <path id="star" d="M0 -12Q1 -1 10 0Q1 1 0 12Q-1 1 -10 0Q-1 -1 0 -12" />
      </defs>
      <path fill="url(#sky)" d="M0 0H800V1000H0Z" />
      <circle cx="437" cy="515" r="255" fill="url(#sun)" />
      <circle cx="437" cy="515" r="82" fill="#fffbd9" />
      <g fill="#fffde9" opacity=".62">
        <path d="M-20 300Q37 265 84 291Q131 287 154 316Q197 310 224 328H-20Z" />
        <path d="M552 379Q585 362 621 365Q663 328 696 346Q751 293 827 330V379Z" />
        <path d="M0 402Q62 365 91 404Q126 402 143 415H0Z" />
      </g>
      <g fill="#fff">
        {[
          [163, 120, 1],
          [659, 280, 0.8],
          [291, 239, 0.7],
          [598, 73, 0.5],
          [480, 124, 1],
          [226, 185, 0.36],
          [679, 177, 0.37],
          [288, 92, 0.3],
        ].map(([x, y, s]) => (
          <use key={x} href="#star" transform={'translate(' + x + ' ' + y + ') scale(' + s + ')'} />
        ))}
      </g>
      <path
        fill="none"
        stroke="#fff"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeDasharray="10 12"
        d="M-15 550C109 549 293 410 228 356C167 306 119 514 362 319"
      />
      <g transform="rotate(-10 449 263)">
        <path fill="url(#light)" d="M231 215 646 159 365 308Z" />
        <path fill="url(#shadow)" d="M365 308 646 159 337 409Z" />
        <path fill="#28ae99" d="M337 409 394 328 475 321Z" />
        <path fill="url(#light)" d="M394 328 646 159 512 434Z" />
        <path fill="#72d6c1" d="M394 328 512 434 412 316Z" />
        <path fill="#6cc6b0" d="M231 215 365 308 378 301Z" />
      </g>
      <g stroke="#206a60" strokeWidth="3" fill="none" strokeLinecap="round">
        <path d="M562 456q10-4 17 5q5-12 17-12M601 420q8-2 12 4q5-9 14-9M632 470q6-2 10 3q3-7 10-7" />
      </g>
      {layers.map(({ y, points, color }, i) => {
        const coords = ridge(y, points, i);
        return (
          <g fill={color} key={y}>
            <polygon points={coords.map(p => p.join(',')).join(' ') + ' 800,1000 0,1000'} />
            {i > 1 &&
              coords.map(([x, h], k) => (
                <use
                  key={k}
                  href="#pine"
                  transform={
                    'translate(' +
                    x +
                    ' ' +
                    (h + 5) +
                    ') scale(' +
                    (0.15 + (1 + Math.sin(19 * x)) * i * 0.06) +
                    ')'
                  }
                />
              ))}
          </g>
        );
      })}
      <path
        fill="url(#river)"
        d="M333 673Q650 670 525 704C470 717 255 730 384 751C475 769 757 785 656 850Q576 921 360 1000H80C257 875 811 839 378 776C148 740 350 716 489 699Q569 684 333 673Z"
      />
      <g fill="#fff9bd">
        {Array.from({ length: 24 }, (_, i) => (
          <rect
            key={i}
            x={410 + Math.sin(i * 53) * 56}
            y={676 + i * 1.4}
            width={4 + (i % 8) * 3}
            height="1.2"
          />
        ))}
      </g>
      {[0, 1].map(side => (
        <g key={side} transform={side ? 'translate(800 0) scale(-1 1)' : ''}>
          <path fill="#045254" d="M0 594Q96 715 295 763L0 881Z" />
          {Array.from({ length: 68 }, (_, i) => (
            <use
              key={i}
              href="#pine"
              fill="#045254"
              transform={
                'translate(' +
                i * 4 +
                ' ' +
                (627 + i * 2.27 + Math.sin(i / 6) * 14) +
                ') scale(' +
                (0.45 + ((1.1 + Math.cos(i * 87 + side * 3)) * (68 - i)) / 30) +
                ')'
              }
            />
          ))}
          <path fill="#013e42" d="M0 760Q260 843 422 1000H0Z" />
          {Array.from({ length: 46 }, (_, i) => (
            <use
              key={i}
              href="#pine"
              fill="#013e42"
              transform={
                'translate(' +
                i * 7 +
                ' ' +
                (790 + i * 3.7) +
                ') scale(' +
                (1 + ((1.2 + Math.sin(i * 421 + side)) * (46 - i)) / 16) +
                ')'
              }
            />
          ))}
        </g>
      ))}
      <path
        filter="url(#paper)"
        opacity=".105"
        style={{ mixBlendMode: 'multiply' }}
        d="M0 0H800V1000H0Z"
      />
      <path fill="url(#base)" d="M0 740H800V1000H0Z" />
    </svg>
  );
}
