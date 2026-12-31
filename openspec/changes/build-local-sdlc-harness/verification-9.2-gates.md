# Delivery version and operator gates

On the reviewed rollout tree, a disposable local Plan parked after two controlled requests. Changing only the native delivery task's version to 99 left the retained start and resume without a version diagnostic. Submitting the original approval changed the private report even though no further request ran.

The owner now checks the native task identity and version before binding the catalog, signaling or advancing work. History and saved Plan reads use the same check. With the unsupported version, history, retained start, resume and approval all refused the run. The report stayed byte-identical at two requests. Restoring the original version recovered the same pending request. Node 24.22.3, frozen Bun 1.4.5, controlled loopback only.
