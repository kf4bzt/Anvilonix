# Instance dialog lifecycle

Edit resources and Live details bind their loading response to the current workflow
version and require the workflow dialog to remain open. Closing the dialog or
opening another workflow invalidates the pending read. Late successful replies
cannot reopen or replace a dialog; late errors cannot leak into another workflow.
Current responses and current errors render normally. Reads are not cancelled on
the server, and this does not change resource-save authorization or semantics.

Validation: 131 Dashboard tests passed, including eight regression scenarios for
closing, out-of-order reads, switching workflows and current versus stale errors.
Synthetic browser checks with five-second delayed replies confirmed a dismissed
Live details read stays closed and the resource form loads normally.
No live instance mutations were used in verification.
