import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

const DRAWER_ROOM_PROPERTY = "--hero-drawer-room";

export interface RoomReading {
  readonly scrollerTop: number;
  readonly scrollTop: number;
  readonly boxTop: number;
}

export const drawerRoomOf = (reading: RoomReading): number =>
  Math.max(
    0,
    Math.floor(reading.boxTop - reading.scrollerTop + reading.scrollTop)
  );

const BOX = "[data-slot=composer-shell]";

export const KeepDrawerRoom = Mount.make(
  "KeepDrawerRoom",
  {},
  (element: HTMLElement) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const scroller = element.parentElement;

        const measure = () => {
          const box = element.querySelector(BOX);

          if (scroller === null || box === null) {
            return;
          }

          const room = drawerRoomOf({
            scrollerTop:
              scroller.getBoundingClientRect().top + scroller.clientTop,
            scrollTop: scroller.scrollTop,
            boxTop: box.getBoundingClientRect().top,
          });

          element.style.setProperty(DRAWER_ROOM_PROPERTY, `${room}px`);
        };

        const observer = new ResizeObserver(measure);

        observer.observe(element);

        if (scroller !== null) {
          observer.observe(scroller);
        }

        measure();

        return observer;
      }),
      (observer) =>
        Effect.sync(() => {
          observer.disconnect();
        })
    ).pipe(Effect.as(Component.noop))
);
