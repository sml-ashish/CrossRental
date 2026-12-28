import { cn } from "@/lib/cn";

/**
 * The Sanghvi crane (the one on the line details page), driving onto the page.
 *
 * The picture is `sanghvi-crane-hd.png`: the line details crane at twice the
 * size, with smooth (anti-aliased) edges and the white fringe from its old white
 * background removed, so it stays clean on the dark page and on retina screens.
 * It stands on a polished floor: a contact shadow under the tyres and a soft
 * reflection, both travelling with it, under a faint spotlight.
 *
 * With `animate`, it rolls in from the left on first load, brakes, and its nose
 * dips and settles, with the wheel hubs turning while it moves. It all ends
 * within about 2.5 seconds, so nothing keeps moving beside the sign-in form. The
 * keyframes are in index.css under `prefers-reduced-motion: no-preference`, so
 * anyone who asked for stillness sees it parked.
 *
 * The hub overlay uses the original picture's 1063 × 394 coordinates (the HD
 * file has the same proportions), so the turning bolts sit on the drawn hubs at
 * any size.
 */
const SRC = "/crossrental/images/sanghvi-crane-hd.png";
const HUBS = [255.5, 400, 664];
const HUB_Y = 326.5;

export function CraneDrive({ animate = false, className }: { animate?: boolean; className?: string }) {
  return (
    <div className={cn("crane-drive relative", animate && "crane-drive--animate", className)} aria-hidden>
      {/* spotlight */}
      <div className="pointer-events-none absolute -inset-x-[10%] -top-[20%] bottom-0 bg-[radial-gradient(ellipse_at_50%_60%,rgba(255,236,214,0.09),transparent_62%)]" />

      <div className="crane-drive__body relative">
        <div className="crane-drive__tilt relative">
          <img src={SRC} alt="" className="block h-auto w-full select-none" draggable={false} />
          <svg viewBox="0 0 1063 394" className="absolute inset-0 h-full w-full">
            {HUBS.map((cx) => (
              <g key={cx} className="crane-drive__hub" style={{ transformOrigin: `${cx}px ${HUB_Y}px` }}>
                <circle cx={cx} cy={HUB_Y} r={27} fill="#a7acb5" />
                {[0, 72, 144, 216, 288].map((angle) => (
                  <circle
                    key={angle}
                    cx={cx + 15 * Math.cos((angle * Math.PI) / 180)}
                    cy={HUB_Y + 15 * Math.sin((angle * Math.PI) / 180)}
                    r={4}
                    fill="#2d3139"
                  />
                ))}
                <circle cx={cx} cy={HUB_Y} r={7} fill="#6b7079" />
              </g>
            ))}
          </svg>
          {/* contact shadow under the tyres */}
          <div className="pointer-events-none absolute inset-x-[18%] -bottom-[2.5%] -z-10 h-[6%] rounded-[50%] bg-black blur-md" />
        </div>

        {/* the floor, with the crane's reflection fading into it */}
        <div className="pointer-events-none relative aspect-[1063/130] overflow-hidden [mask-image:linear-gradient(to_bottom,black,transparent)]">
          <img
            src={SRC}
            alt=""
            draggable={false}
            className="block h-auto w-full -scale-y-100 opacity-25 blur-[1.5px] select-none"
          />
        </div>
      </div>

      <div className="absolute inset-x-0 h-px bg-gradient-to-r from-transparent via-white/15 to-transparent [top:calc(100%*394/524)]" />
    </div>
  );
}
