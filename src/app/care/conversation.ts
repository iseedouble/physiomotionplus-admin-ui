import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { DatePipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ButtonModule } from "primeng/button";
import { TextareaModule } from "primeng/textarea";
import { CareService, CareError, CareMessage } from "./care.service";

type ConversationSession = {
  id: string;
  controller: AbortController;
  cursor: number | null;
  syncing: boolean;
  queued: boolean;
  target: number;
};

const pageSize = 50;

@Component({
  selector: "app-care-conversation",
  imports: [FormsModule, ButtonModule, TextareaModule, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="mt-5 space-y-4 border-t border-line pt-5"
      aria-label="Private conversation / Conversation privée"
    >
      <div class="flex flex-wrap justify-between gap-2">
        <h2 class="font-semibold">
          {{
            care.t(
              "Private video conversation",
              "Conversation privée sur la vidéo"
            )
          }}
        </h2>
        <div class="flex items-center gap-2">
          <span class="text-xs text-muted" role="status">{{ status() }}</span>
          <button pButton text type="button" [disabled]="closed()" (click)="refreshMessages()">
            {{ care.t("Refresh", "Actualiser") }}
          </button>
        </div>
      </div>
      <p class="text-sm text-muted">
        {{
          care.t(
            "Visible only to you and your connected physio or client.",
            "Visible uniquement par vous et votre physiothérapeute ou client connecté."
          )
        }}
      </p>
      @if (hasOlder()) {
        <button
          pButton
          text
          type="button"
          [disabled]="loadingOlder()"
          (click)="older()"
        >
          {{
            care.t("Load earlier messages", "Charger les messages précédents")
          }}
        </button>
      }
      <div
        class="max-h-96 space-y-3 overflow-y-auto rounded-xl bg-canvas p-4"
        aria-live="polite"
        aria-relevant="additions"
      >
        @for (message of ordered(); track message.id) {
          <article
            class="max-w-[90%] rounded-xl border border-line bg-white p-3"
            [class.ml-auto]="
              message.senderRole === (care.isPhysio ? 'physio' : 'client')
            "
          >
            <p class="mb-1 text-xs font-medium">
              {{
                message.senderName ||
                  care.t("Name unavailable", "Nom indisponible")
              }}
              · <time>{{ message.createdAt | date: "short" }}</time>
            </p>
            <p class="whitespace-pre-wrap break-words text-sm">
              {{ message.body }}
            </p>
          </article>
        } @empty {
          <p class="text-sm text-muted">
            {{
              care.t(
                "No messages yet. Ask a question about this video.",
                "Aucun message. Posez une question sur cette vidéo."
              )
            }}
          </p>
        }
      </div>
      @if (error()) {
        <p role="alert" class="text-sm text-red-700">{{ error() }}</p>
      }
      <form class="space-y-3" (ngSubmit)="send()">
        <label
          class="block text-sm font-medium"
          [for]="'message-' + threadId()"
          >{{ care.t("Message", "Message") }}</label
        >
        <textarea
          pTextarea
          class="w-full"
          rows="3"
          maxlength="4000"
          [id]="'message-' + threadId()"
          name="message"
          [ngModel]="draft()"
          (ngModelChange)="draft.set($event)"
          [disabled]="sending() || closed()"
        ></textarea>
        <div class="flex justify-between gap-3">
          <span class="text-xs text-muted">{{ draft().length }} / 4000</span
          ><button
            pButton
            type="submit"
            [loading]="sending()"
            [disabled]="!draft().trim() || sending() || closed()"
          >
            {{ care.t("Send", "Envoyer") }}
          </button>
        </div>
      </form>
    </section>
  `,
})
export class Conversation {
  readonly care = inject(CareService);
  readonly threadId = input.required<string>();
  readonly messages = signal<CareMessage[]>([]);
  readonly ordered = computed(() =>
    [...this.messages()].sort((a, b) => a.sequence - b.sequence),
  );
  readonly draft = signal("");
  readonly error = signal("");
  readonly status = signal("");
  readonly sending = signal(false);
  readonly closed = signal(false);
  readonly hasOlder = signal(false);
  readonly loadingOlder = signal(false);
  private pending: { id: string; body: string } | null = null;
  private generation = 0;
  private session: ConversationSession | null = null;
  constructor() {
    effect((onCleanup) => {
      const id = this.threadId();
      const user = this.care.auth.user();
      this.generation++;
      this.messages.set([]);
      this.draft.set("");
      this.pending = null;
      this.error.set("");
      this.closed.set(false);
      this.hasOlder.set(false);
      this.sending.set(false);
      this.loadingOlder.set(false);
      if (!user || !id) return;

      const session: ConversationSession = {
        id,
        controller: new AbortController(),
        cursor: null,
        syncing: false,
        queued: false,
        target: 0,
      };
      this.session = session;
      onCleanup(() => {
        session.controller.abort();
        this.session = null;
        this.generation++;
      });

      untracked(() => {
        void this.refreshMessages(session);
        void this.watchUpdates(session);
      });
    });
  }
  async refreshMessages(session = this.session): Promise<void> {
    if (!session || !this.isCurrent(session)) return;
    session.queued = true;
    if (session.syncing) return;

    session.syncing = true;
    this.status.set(this.care.t("Updating…", "Mise à jour…"));
    try {
      while (session.queued && this.isCurrent(session)) {
        session.queued = false;
        const initial = session.cursor === null;
        const path = `/threads/${encodeURIComponent(session.id)}/messages`;
        const list = await this.care.request<CareMessage[]>(
          initial ? path : `${path}?after=${session.cursor}`,
          "GET",
          undefined,
          session.controller.signal,
        );
        if (!this.isCurrent(session)) return;
        this.merge(list);
        session.cursor = Math.max(session.cursor ?? 0, ...list.map((message) => message.sequence));
        if (initial) this.hasOlder.set(list.length === pageSize);
        if ((!initial && list.length === pageSize) || (initial && session.target > session.cursor)) {
          session.queued = true;
        }
      }
      this.closed.set(false);
      this.status.set(this.care.t("Up to date", "À jour"));
      this.error.set("");
    } catch (failure) {
      if (!this.isCurrent(session)) return;
      if (failure instanceof CareError && [401, 403, 404].includes(failure.status)) {
        this.closeConversation(session);
      }
      this.status.set(this.care.t("Could not refresh", "Actualisation impossible"));
      this.error.set(this.care.error(failure));
    } finally {
      session.syncing = false;
    }
  }

  private async watchUpdates(session: ConversationSession): Promise<void> {
    const signal = session.controller.signal;
    let retryDelay = 1_000;
    while (this.isCurrent(session)) {
      try {
        for await (const sequence of this.care.conversationUpdates(session.id, signal)) {
          if (!this.isCurrent(session)) return;
          if (sequence === "closed") {
            this.closeConversation(session);
            return;
          }
          retryDelay = 1_000;
          session.target = Math.max(session.target, sequence);
          if (session.cursor !== null && session.target > session.cursor) {
            void this.refreshMessages(session);
          } else if (!session.syncing && session.cursor === null) {
            void this.refreshMessages(session);
          }
        }
      } catch (failure) {
        if (!this.isCurrent(session)) return;
        if (failure instanceof CareError && [401, 403].includes(failure.status)) {
          this.closeConversation(session);
          this.error.set(this.care.error(failure));
          return;
        }
        // During rollout, an older API can keep serving the manual refresh action.
        if (failure instanceof CareError && failure.status === 404) return;
      }
      if (!this.isCurrent(session)) return;
      await new Promise<void>((resolve) => {
        const finish = () => {
          signal.removeEventListener("abort", finish);
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(finish, retryDelay);
        signal.addEventListener("abort", finish, { once: true });
      });
      retryDelay = Math.min(retryDelay * 2, 30_000);
    }
  }

  private isCurrent(session: ConversationSession): boolean {
    return this.session === session && this.threadId() === session.id && !session.controller.signal.aborted;
  }

  private closeConversation(session: ConversationSession): void {
    session.controller.abort();
    this.messages.set([]);
    this.draft.set("");
    this.pending = null;
    this.hasOlder.set(false);
    this.closed.set(true);
    this.status.set(this.care.t("Conversation unavailable", "Conversation indisponible"));
  }
  private merge(list: CareMessage[]) {
    this.messages.update((old) => [
      ...new Map([...old, ...list].map((m) => [m.id, m])).values(),
    ]);
  }
  async older() {
    if (this.loadingOlder() || this.closed()) return;
    const generation = this.generation;
    this.loadingOlder.set(true);
    try {
      const before = this.ordered()[0]?.sequence ?? 0;
      const list = await this.care.request<CareMessage[]>(
        `/threads/${this.threadId()}/messages?before=${before}`,
      );
      if (generation === this.generation) {
        this.merge(list);
        this.hasOlder.set(list.length === 50);
      }
    } catch (e) {
      if (generation === this.generation) this.error.set(this.care.error(e));
    } finally {
      if (generation === this.generation) this.loadingOlder.set(false);
    }
  }
  async send() {
    if (this.sending() || !this.draft().trim() || this.closed()) return;
    const generation = this.generation;
    const body = this.draft().trim();
    if (this.pending?.body !== body)
      this.pending = { id: crypto.randomUUID(), body };
    this.sending.set(true);
    this.error.set("");
    try {
      const message = await this.care.request<CareMessage>(
        `/threads/${this.threadId()}/messages`,
        "POST",
        this.pending,
      );
      if (generation === this.generation) {
        this.merge([message]);
        this.draft.set("");
        this.pending = null;
      }
    } catch (e) {
      if (generation === this.generation) this.error.set(this.care.error(e));
    } finally {
      if (generation === this.generation) this.sending.set(false);
    }
  }
}
